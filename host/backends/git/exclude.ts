/**
 * Design 011 N9 / §10-3: the one write this plugin makes into a human's repository — one line in
 * `<repo>/.git/info/exclude` hiding the worktree directory. Local (never committed), idempotent, reversible
 * (delete the line). The file's path comes from git (`rev-parse --git-path info/exclude`), so a linked
 * worktree or a submodule resolves to its repository's own `.git/info`. Any failure is one log line and
 * the caller goes on (L27): the exclude keeps `git status` quiet, it is not a correctness dependency.
 */
import type { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

/** Matches the line with or without a trailing slash, so either spelling counts as "already there". */
function hasExcludeLine(text: string, dir: string): boolean {
  return text.split('\n').some((line) => {
    const trimmed = line.trim()
    return trimmed === dir || trimmed === `${dir}/`
  })
}

/**
 * The read-modify-write of one exclude file runs in a chain per file: two bots' first turns in rooms of one repository
 * prepare concurrently, and unserialised the second read can land between the first write's truncate and its bytes —
 * it then writes back only this plugin's line and the human's own exclude lines are gone (measured, not hypothetical).
 */
const writes = new Map<string, Promise<void>>()

export async function excludeWorktrees(
  exec: typeof execFile, repo: string, dir: string, timeoutMs: number, log: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  try {
    // One short git call of its own (a failure below must not be mistaken for the prepare's).
    const path = await new Promise<string>((resolvePromise, reject) => {
      exec('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: repo, timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) => {
        if (error !== null) reject(error)
        else resolvePromise(stdout.toString().trim())
      })
    })
    // `--git-path` answers relative to `repo` when the repository is the cwd's own.
    const file = isAbsolute(path) ? path : resolve(repo, path)
    await mkdir(dirname(file), { recursive: true })
    const previous = writes.get(file) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(async () => {
      const current = await readFile(file, 'utf8').catch(() => '')
      if (hasExcludeLine(current, dir)) return
      await writeFile(file, `${current}${current.length > 0 && !current.endsWith('\n') ? '\n' : ''}${dir}/\n`, 'utf8')
    })
    writes.set(file, next)
    try {
      await next
    } finally {
      if (writes.get(file) === next) writes.delete(file)
    }
  } catch (error) {
    log('session.worktreeExcludeFailed', { repo, dir, reason: String(error) })
  }
}
