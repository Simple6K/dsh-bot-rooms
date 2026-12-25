/**
 * #4 decision A: a dispatch lineage shares its worktree across rounds (design 010 D2 / N2), so settlement alone keeps
 * it for a possible follow-up. The directory goes back only when the lineage closes: the final allowed round settles
 * (report, sink end, human cancel, failed open), the room or bot is deleted, the records are purged, or startup
 * recovery finds a closed lineage that still has its directory. Record / card first; cleanup failure is only logged.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createApp } from '../../host/app/index.ts'
import { createGitWorktree } from '../../host/backends/git/index.ts'
import { BackendOpenError } from '../../host/ports.ts'
import { ScriptedBackend, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorkers } from './helpers.ts'
import { logsOf, setup } from './worker-follow-up-helpers.ts'
import { roomWith, workerCardOf } from './worker-receipt-helpers.ts'

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

async function makeRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-worktree-cleanup-')))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

describe('#4 worktree cleanup (decision A: a lineage closes)', () => {
  it('an earlier round keeps the shared worktree; the final allowed round gives it back once, after the record and card are written', async (t) => {
    const built = await setup(t, { workerFollowUpRoundsMax: 2 })
    const { app, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'round one' })
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Failed', body: 'not done', outcome: 'failed' })
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'failed')
    assert.deepEqual(worktree.removals, [], 'round 1 of 2 may still be followed up: its worktree stays')
    const second = (await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'fresh' })).dispatch
    assert.equal(second.worktreePath, first.worktreePath, 'the whole chain shares round 1\'s directory')
    let atRemove: { readonly state: string | undefined; readonly card: string | undefined } | undefined
    const remove = worktree.remove.bind(worktree)
    worktree.remove = async (path) => {
      atRemove = { state: app.facade.dispatch.get(second.id)?.state, card: (await workerCardOf(app, roomId, second.id))?.card?.state }
      await remove(path)
    }
    await app.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'Done', body: 'all set', outcome: 'succeeded' })
    assert.deepEqual(atRemove, { state: 'succeeded', card: 'done' }, 'commit point first: the record and the card are final before the directory goes')
    assert.deepEqual(worktree.removals, [first.worktreePath], 'the final round closes the lineage: the directory goes back exactly once')
  })

  it('a human cancel of the final allowed round cancels the worker first, then removes after the record failed and the card is terminated', async (t) => {
    const built = await setup(t, { workerFollowUpRoundsMax: 1 })
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const started = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'only round' })
    let atRemove: { readonly state: string | undefined; readonly card: string | undefined; readonly cancels: number } | undefined
    const remove = worktree.remove.bind(worktree)
    worktree.remove = async (path) => {
      atRemove = {
        state: app.facade.dispatch.get(started.id)?.state,
        card: (await workerCardOf(app, roomId, started.id))?.card?.state,
        cancels: workers.opened[0]!.cancels.length,
      }
      await remove(path)
    }
    await app.dispatch.cancel(started.id)
    assert.deepEqual(atRemove, { state: 'failed', card: 'terminated', cancels: 1 }, 'the worker was cancelled and the card terminated before the directory went')
    assert.deepEqual(worktree.removals, [started.worktreePath])
  })

  it('a run ending without a report and an open failure on the final round close the lineage too — one removal each, never a double remove', async (t) => {
    const built = await setup(t, { workerFollowUpRoundsMax: 1 })
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'sink idle' })
    workers.sink(0).onStatus({ kind: 'idle' })
    await waitFor(() => app.facade.dispatch.get(first.id)?.state, (state) => state === 'unknown', 'unknown settlement')
    await waitFor(() => worktree.removals.length, (count) => count === 1, 'worktree removed after the sink end')
    assert.deepEqual(worktree.removals, [first.worktreePath])
    workers.failNextWith = new BackendOpenError('config', false, 'cannot run workers')
    await assert.rejects(app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fails to open' }), /cannot run workers/u)
    const failed = app.storage.dispatches.list().find((record) => record.id !== first.id)
    assert.equal(failed?.state, 'failed')
    assert.deepEqual(worktree.removals, [first.worktreePath, failed?.worktreePath], 'the failed open closes the final round and the start rollback does not remove it again')
  })

  it('deleting a room or a bot closes its lineages and gives each shared worktree back once; a history clear keeps it for follow-up', async (t) => {
    const built = await setup(t)
    const { app, worktree } = built
    const ada = await app.facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })
    const bob = await app.facade.bots.create({ name: 'Bob', workingDirs: ['/repos/alpha'] })
    const roomA = (await app.facade.rooms.create({ name: 'A', memberIds: [ada.id, bob.id], replyMode: 'mentions' })).id
    const roomB = (await app.facade.rooms.create({ name: 'B', memberIds: [ada.id, bob.id], replyMode: 'mentions' })).id
    const a1 = await app.facade.dispatch.start(ada.id, { roomId: roomA, repo: '/repos/alpha', task: 'a1' })
    await app.facade.dispatch.report(a1.id, { dispatchId: a1.id, subject: 'Failed', body: 'red', outcome: 'failed' })
    const a2 = (await app.facade.dispatch.followUp(ada.id, { dispatchId: a1.id, revision: 'a2', mode: 'fresh' })).dispatch
    const b1 = await app.facade.dispatch.start(bob.id, { roomId: roomB, repo: '/repos/alpha', task: 'b1' })
    await app.dispatch.cancelRoom(roomA, 'history cleared')
    assert.equal(app.facade.dispatch.get(a2.id)?.state, 'failed')
    assert.deepEqual(worktree.removals, [], 'a history clear keeps the records open for a follow-up')
    await app.dispatch.cancelRoom(roomA, 'room removed')
    assert.deepEqual(worktree.removals, [a1.worktreePath], 'deleting the room closes the shared chain and removes its directory once')
    assert.equal(await app.dispatch.purgeOrphans(new Set([roomB])), 2)
    assert.deepEqual(worktree.removals, [a1.worktreePath], 'purgeOrphans does not remove an already-given-back directory again')
    await app.dispatch.cancelBot(bob.id)
    assert.deepEqual(worktree.removals, [a1.worktreePath, b1.worktreePath], 'deleting the bot closes all of its lineages, running or settled')
  })

  it('purgeOrphans removes each purged chain\'s worktree after its records are deleted, leaving kept rooms alone', async (t) => {
    const built = await setup(t)
    const { app, worktree } = built
    const ada = await app.facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })
    const goneRoom = (await app.facade.rooms.create({ name: 'gone', memberIds: [ada.id], replyMode: 'mentions' })).id
    const keptRoom = (await app.facade.rooms.create({ name: 'kept', memberIds: [ada.id], replyMode: 'mentions' })).id
    const gone = await app.facade.dispatch.start(ada.id, { roomId: goneRoom, repo: '/repos/alpha', task: 'gone' })
    const kept = await app.facade.dispatch.start(ada.id, { roomId: keptRoom, repo: '/repos/alpha', task: 'kept' })
    let recordAtRemove: string | undefined = 'not called'
    const remove = worktree.remove.bind(worktree)
    worktree.remove = async (path) => {
      if (path === gone.worktreePath) recordAtRemove = String(app.facade.dispatch.get(gone.id)?.state)
      await remove(path)
    }
    assert.equal(await app.dispatch.purgeOrphans(new Set([keptRoom])), 1)
    assert.equal(recordAtRemove, 'undefined', 'the record was deleted before its worktree went (commit point first)')
    assert.deepEqual(worktree.removals, [gone.worktreePath])
    assert.equal(app.facade.dispatch.get(kept.id)?.state, 'running', 'a kept room\'s running dispatch keeps its worktree')
  })

  it('a cleanup failure is only logged, never changes the settlement; startup recovery retries; a gone directory falls back to prune', async (t) => {
    const built = await setup(t, { workerFollowUpRoundsMax: 1 })
    const { app, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'done' })
    worktree.failRemove = new Error('worktree is busy')
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Done', body: 'ok', outcome: 'succeeded' })
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'succeeded', 'the settlement is unaffected by the cleanup failure')
    assert.deepEqual(worktree.removals, [])
    assert.deepEqual(logsOf(built, 'dispatch.worktreeRemoveFailed').map((data) => [data.dispatchId, data.path, data.reason]), [[first.id, first.worktreePath, 'Error: worktree is busy']])
    assert.equal(existsSync(first.worktreePath), true, 'the directory stays when remove fails')
    // A restart retries the closed lineage whose directory outlived the failed removal.
    worktree.failRemove = undefined
    await app.dispose()
    const next = await built.build({ workerFollowUpRoundsMax: 1 })
    assert.deepEqual(worktree.removals, [first.worktreePath], 'recover retries cleanup of the closed lineage')
    assert.equal(next.facade.dispatch.get(first.id)?.state, 'succeeded')
    // A directory deleted by hand makes remove throw: the repository is pruned instead, with no new failure log.
    const second = await next.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'gone on disk' })
    rmSync(second.worktreePath, { recursive: true, force: true })
    worktree.failRemove = new Error('not a working tree')
    await next.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'Done', body: 'ok', outcome: 'succeeded' })
    assert.equal(next.facade.dispatch.get(second.id)?.state, 'succeeded')
    assert.equal(worktree.prunes.length, 1, 'the gone directory falls back to prune')
    assert.equal(worktree.prunes[0]?.endsWith('/repos/alpha'), true)
    assert.deepEqual(worktree.removals, [first.worktreePath], 'the gone directory is not recorded as a failed removal')
    assert.equal(logsOf(built, 'dispatch.worktreeRemoveFailed').length, 1, 'no second failure log for the pruned directory')
  })

  it('real git: closing the lineage removes the directory, keeps the branch and leaves the main checkout intact', async (t) => {
    const storage = await createHarness()
    const repo = await makeRepo()
    const worktree = createGitWorktree()
    const workers = new FakeWorkers()
    const app = createApp(await storage.open(), { backendFor: () => new ScriptedBackend(), openWorker: workers.openWorker, worktree }, { workerFollowUpRoundsMax: 1, sleep: async () => {} })
    await app.recover()
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
      await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })
    const bot = await app.facade.bots.create({ name: 'Ada', workingDirs: [repo] })
    const room = await app.facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
    const dispatch = await app.facade.dispatch.start(bot.id, { roomId: room.id, repo, task: 'commit something' })
    assert.equal(existsSync(dispatch.worktreePath), true)
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'Done', body: 'done', outcome: 'succeeded' })
    assert.equal(existsSync(dispatch.worktreePath), false, 'the directory is gone after the final round settles')
    assert.notEqual(await git(repo, ['rev-parse', '--verify', `refs/heads/${dispatch.branch}`]), '', 'the branch stays')
    assert.equal((await git(repo, ['worktree', 'list'])).includes(dispatch.worktreePath), false, 'the worktree list no longer names the directory')
    assert.equal((await git(repo, ['status', '--porcelain'])).includes('.agents/worktrees'), false, 'the main checkout stays clean')
  })
})
