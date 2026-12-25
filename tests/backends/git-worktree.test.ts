/**
 * The `GitWorktree` adapter against real git in a temporary repository (design 011 S4, §7 「真 git 用例」):
 * `prepare` → a worktree on a new branch at HEAD under `.agents/worktrees/` and ONE exclude line hiding that
 * directory (idempotent, N9 / L27); `remove` → the directory goes, the branch stays (F3); a directory deleted by
 * hand → `remove` throws and `prune` clears the list (L15); `repoRootOf` → the realpath of the outer root for a
 * sub-directory, `undefined` outside a repository (N13); `list` → the repository's worktree paths (§4.4 ③).
 */
import assert from 'node:assert/strict'
import { execFile as realExecFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createGitWorktree } from '../../host/backends/git/index.ts'
import { removeWorktree } from '../../host/worktree-paths.ts'

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    realExecFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

/** A real repository with one commit (a tracked `sub/` for the sub-path variant), isolated git identity; a realpath (macOS's tmp is a symlink). */
async function makeRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-worktree-')))
  await git(dir, ['init', '-q'])
  await writeFile(join(dir, 'README.md'), 'hello\n')
  await mkdir(join(dir, 'sub'))
  await writeFile(join(dir, 'sub', 'note.txt'), 'tracked\n')
  await git(dir, ['add', '-A'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '-m', 'init'])
  return dir
}

describe('GitWorktree adapter (real git)', () => {
  const repos: string[] = []
  after(async () => {
    for (const repo of repos) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  it('prepare: a worktree on a new branch at HEAD under .agents/worktrees/, and exactly one exclude line however many prepares; git status stays clean', async () => {
    const repo = await makeRepo()
    repos.push(repo)
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const worktree = createGitWorktree({ log: (event, data) => { logs.push({ event, data }) } })
    const head = await git(repo, ['rev-parse', 'HEAD'])
    const branch = 'bot-rooms/bot_abc123-0123456789ab'
    const first = await worktree.prepare(repo, branch)
    assert.equal(first.baseCommit, head)
    assert.equal(first.path, `${repo}/.agents/worktrees/bot-rooms-bot_abc123-0123456789ab`)
    assert.equal(await git(first.path, ['rev-parse', 'HEAD']), head, 'the worktree checks out HEAD')
    assert.equal(await git(first.path, ['rev-parse', '--abbrev-ref', 'HEAD']), branch, 'on its own branch')
    assert.ok((await git(first.path, ['branch', '--list', branch])).includes(branch), 'the branch is the repository\'s')
    assert.deepEqual(await git(repo, ['status', '--porcelain', '--untracked-files=normal']).then((out) => out.split('\n').filter((line) => line.length > 0)), [], 'the worktree directory is hidden from git status')
    const exclude = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')
    assert.equal(exclude.split('\n').filter((line) => line.trim() === '.agents/worktrees/').length, 1, 'one line, trailing slash')
    // A dispatch's prepare goes through the same exclude: still one line.
    const second = await worktree.prepare(repo, 'bot-rooms/disp_1')
    assert.equal(second.path, `${repo}/.agents/worktrees/bot-rooms-disp_1`)
    const again = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')
    assert.equal(again.split('\n').filter((line) => line.trim() === '.agents/worktrees/').length, 1, 'idempotent')
    assert.deepEqual(logs, [], 'nothing to log on the happy path')
    assert.equal((await worktree.list!(repo)).length, 3, 'the main worktree and the two linked ones are listed')
    assert.ok((await worktree.list!(repo)).includes(first.path))
    // remove: the directory goes, the branch stays.
    await worktree.remove(first.path)
    assert.ok((await git(repo, ['branch', '--list', branch])).includes(branch), 'the branch stays (F3)')
    assert.ok(!(await worktree.list!(repo)).includes(first.path))
  })

  it('prepare from a linked worktree (design 011 N12): the new worktree is a SIBLING under the main repository root, based on `repo`\'s HEAD; `--git-common-dir` answers the main `.git` from both sides; the exclude line lands there once', async () => {
    const repo = await makeRepo()
    repos.push(repo)
    const worktree = createGitWorktree()
    const mainHead = await git(repo, ['rev-parse', 'HEAD'])
    // The session's copy, then a commit only it has.
    const session = await worktree.prepare(repo, 'bot-rooms/bot_s-000000000000')
    await writeFile(join(session.path, 'note.txt'), 'bot work\n')
    await git(session.path, ['add', '-A'])
    await git(session.path, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '-m', 'bot work'])
    const sessionHead = await git(session.path, ['rev-parse', 'HEAD'])
    assert.notEqual(sessionHead, mainHead)
    // The placement root: git's own answer, from the main checkout and from the linked worktree alike.
    assert.equal(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), join(repo, '.git'))
    assert.equal(await git(session.path, ['rev-parse', '--path-format=absolute', '--git-common-dir']), join(repo, '.git'))
    const worker = await worktree.prepare(session.path, 'bot-rooms/disp_1')
    assert.equal(worker.path, `${repo}/.agents/worktrees/bot-rooms-disp_1`, 'under the main root')
    assert.ok(!worker.path.startsWith(`${session.path}/`), 'not inside the session copy')
    assert.equal(worker.baseCommit, sessionHead, 'the base is the copy\'s HEAD')
    assert.equal(await git(worker.path, ['rev-parse', 'HEAD']), sessionHead)
    assert.equal(await git(worker.path, ['log', '-1', '--format=%s']), 'bot work', 'the worker sees the session\'s commit')
    assert.equal((await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((line) => line.trim() === '.agents/worktrees/').length, 1, 'one exclude line in the main .git')
    // The session's copy goes: the worker's directory stays and the worktree table has nothing stale.
    await worktree.remove(session.path)
    assert.equal(await git(worker.path, ['rev-parse', 'HEAD']), sessionHead, 'intact')
    const list = await git(repo, ['worktree', 'list', '--porcelain'])
    assert.ok(list.split('\n').includes(`worktree ${worker.path}`), 'still listed')
    assert.ok(!list.includes('prunable'), 'no stale entry')
    await worktree.remove(worker.path)
    assert.equal((await worktree.list!(repo)).length, 1, 'only the main checkout is left')
  })

  it('an exclude file that cannot be found is one log line, never a failed prepare (L27)', async () => {
    const repo = await makeRepo()
    repos.push(repo)
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    // The one git call the exclude write makes fails (a damaged repository): the prepare must still go on.
    const execFile: typeof import('node:child_process').execFile = ((command: string, args: readonly string[], options: object, callback: (error: Error | null, stdout: unknown) => void) => {
      if (args.includes('--git-path')) { callback(new Error('fatal: not a git repository'), ''); return }
      return realExecFile(command, [...args], options as never, callback as never)
    }) as typeof import('node:child_process').execFile
    const worktree = createGitWorktree({ log: (event, data) => { logs.push({ event, data }) }, execFile })
    const prepared = await worktree.prepare(repo, 'bot-rooms/bot_x-000000000000')
    assert.ok(prepared.path.startsWith(`${repo}/.agents/worktrees/`), 'the prepare went on')
    assert.equal(logs.filter((entry) => entry.event === 'session.worktreeExcludeFailed').length, 1)
    assert.match(String(logs[0]!.data.reason), /not a git repository/u)
  })

  it('concurrent prepares of one repository serialise the exclude write: the human\'s own exclude lines survive every round (N9 / L27)', async () => {
    const repo = await makeRepo()
    repos.push(repo)
    await mkdir(join(repo, '.git', 'info'), { recursive: true })
    await writeFile(join(repo, '.git', 'info', 'exclude'), '# human\nbuild/\n', 'utf8')
    // The exclude write's own git call is real; the worktree adds are not (eight parallel `git worktree add` would race
    // git's own locks, which is not this code) — every prepare still reads, decides and writes the exclude file.
    const execFile: typeof import('node:child_process').execFile = ((command: string, args: readonly string[], options: object, callback: (error: Error | null, stdout: unknown) => void) => {
      if (args.includes('worktree') && args.includes('add')) { callback(null, ''); return }
      return realExecFile(command, [...args], options as never, callback as never)
    }) as typeof import('node:child_process').execFile
    const worktree = createGitWorktree({ execFile })
    for (let round = 0; round < 20; round += 1) {
      await Promise.all(Array.from({ length: 8 }, (_, index) => worktree.prepare(repo, `bot-rooms/bot_c${String(round)}-${String(index)}`)))
    }
    const lines = (await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).split('\n')
    assert.ok(lines.includes('# human') && lines.includes('build/'), 'the human\'s lines survived 20 rounds of 8 concurrent prepares')
    assert.equal(lines.filter((line) => line.trim() === '.agents/worktrees/').length, 1, 'one line of ours')
  })

  it('a directory deleted by hand: `removeWorktree` ends with the list no longer naming it and no failure logged (L15); repoRootOf answers the realpath of the outer root, or undefined', async () => {
    const repo = await makeRepo()
    repos.push(repo)
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const worktree = createGitWorktree({ log: (event, data) => { logs.push({ event, data }) } })
    const prepared = await worktree.prepare(repo, 'bot-rooms/bot_y-000000000000')
    await rm(prepared.path, { recursive: true, force: true })
    assert.ok((await worktree.list!(repo)).includes(prepared.path), 'the list still names the gone directory')
    // `host/worktree-paths.ts` `removeWorktree`: git itself may remove the stale entry, or it throws and the directory
    // is pruned — either way the list is clean afterwards and a gone directory is never a failure.
    await removeWorktree(worktree, prepared.path, (event, data) => { logs.push({ event, data }) })
    assert.ok(!(await worktree.list!(repo)).includes(prepared.path), 'gone from the list')
    assert.deepEqual(logs, [], 'a gone directory is not a failure')
    // repoRootOf: the sub-path variant's premise (N13).
    assert.equal(await worktree.repoRootOf!(join(repo, 'sub')), repo, 'a sub-directory answers the repository root')
    assert.equal(await worktree.repoRootOf!(repo), repo, 'the root itself')
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-not-a-repo-')))
    repos.push(outside)
    assert.equal(await worktree.repoRootOf!(outside), undefined, 'outside any repository')
  })
})
