/**
 * GitWorktree adapter (ADR-9): `git worktree add` / `remove` as short-lived subprocesses. The
 * design names `ctx.subprocess`; this adapter uses `node:child_process` because the command is
 * one-shot and the dsh subprocess service brings a spec / credential model meant for long-lived
 * agents (recorded in DECISIONS). Output is never echoed beyond stderr (F10 / F11).
 */
import { execFile } from 'node:child_process'
import { WorktreeFailed, type GitWorktree } from '../../ports.ts'

export interface GitWorktreeOptions {
  /** Where worktrees live; default `.agents/worktrees` under the repo (design ADR-9). */
  readonly root?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly execFile?: typeof execFile | undefined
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

export function createGitWorktree(options: GitWorktreeOptions = {}): GitWorktree {
  const exec = options.execFile ?? execFile
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS
  const root = options.root ?? '.agents/worktrees'

  return {
    async prepare(repo, branch) {
      const baseCommit = await git(exec, repo, ['rev-parse', 'HEAD'], timeoutMs)
      const path = `${repo.replace(/\/+$/, '')}/${root}/${branch.replaceAll('/', '-')}`
      await git(exec, repo, ['worktree', 'add', '-b', branch, path, baseCommit], timeoutMs)
      return { path, baseCommit }
    },
    async remove(path) {
      await git(exec, undefined, ['worktree', 'remove', '--force', path], timeoutMs)
    },
  }
}
