/**
 * #4 (decision 2): the test spawn double mirrors the production dsh subprocess seam — detached process group,
 * terminate() signals the whole group (SIGTERM → SIGKILL after graceMs), waitForExit() waits until the group is empty.
 * A cancelled worker that spawned a same-group grandchild leaves no process in that group; a worker execution that
 * still has not ended within workerRetireWaitMs after the cancel is recorded as `dispatch.cancelResidual` without any
 * env entry or token. (A grandchild that starts its own process group cannot be reached by the group signal — known
 * limitation, recorded in DECISIONS.md.)
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { createApp } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { logsOf, setup as followUpSetup } from './worker-follow-up-helpers.ts'
import { roomWith, workerCardOf } from './worker-receipt-helpers.ts'

const fakeWorker = fileURLToPath(new URL('./helpers/fake-worker-tree.mjs', import.meta.url))

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

async function makeRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-worker-tree-')))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

describe('#4 worker cancel: the whole process group goes and a residual execution is logged', () => {
  it('cancelling a worker that ignores SIGTERM and has a same-group grandchild: SIGKILL reaches the group and neither process is left', async (t) => {
    const storage = await createHarness()
    const repo = await makeRepo()
    const pidDir = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-tree-pids-'))
    const pidFile = join(pidDir, 'pids.json')
    const spawn = createNodeSpawn()
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const backends = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log: (event, data) => { logs.push({ event, data }) },
      readSoul: async () => '',
      readMemory: async () => '',
      claudeStreamJson: {
        enabled: true, spawn,
        limits: { exitGraceMs: 2_000, terminateGraceMs: 150, idleDisposeMs: 60_000, idleRecheckMs: 50, workerProgressMinIntervalMs: 50 },
        issueToken: (identity) => `tk-${identity.botId}-${identity.dispatchId ?? 'bot'}`,
        revokeToken: () => undefined,
      },
    })
    const app = createApp(await storage.open(), backends, { log: (event, data) => { logs.push({ event, data }) } })
    await app.recover()
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
      await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
      rmSync(pidDir, { recursive: true, force: true })
    })
    const bot = await app.facade.bots.create({
      name: 'Ada', workingDirs: [repo],
      agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeWorker, '--pid-file', pidFile] },
    })
    const room = await app.facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
    const dispatch = await app.facade.dispatch.start(bot.id, { roomId: room.id, repo, task: 'spawn a same-group child and hang' })
    await waitFor(() => existsSync(pidFile), (ready) => ready, 'the fake worker wrote its pid file')
    const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { readonly parent: number; readonly child: number }
    const call = spawn.calls.find((entry) => entry.spec.cwd === dispatch.worktreePath)
    assert.ok(call !== undefined)
    assert.equal(call.child.pid, pids.parent)
    assert.equal(alive(pids.parent), true)
    assert.equal(alive(pids.child), true, 'the grandchild is alive before the cancel')

    await app.dispatch.cancel(dispatch.id, 'tree cancel')

    assert.equal(app.facade.dispatch.get(dispatch.id)?.state, 'failed')
    assert.equal((await workerCardOf(app, room.id, dispatch.id))?.card?.state, 'terminated')
    await waitFor(() => alive(pids.child), (still) => !still, 'the same-group grandchild is gone after the cancel')
    assert.equal(alive(pids.parent), false, 'the worker itself is gone too')
    assert.equal(call.terminates >= 1, true, 'the teardown reached the spawn seam\'s terminate()')
    assert.equal(logsOf({ logs }, 'dispatch.cancelResidual').length, 0, 'nothing was left running in the group')
    assert.equal(existsSync(dispatch.worktreePath), true, 'round 1 of 5 stays follow-up-able: its worktree is kept')
  })

  it('a worker execution that never ends within workerRetireWaitMs after the cancel is logged as dispatch.cancelResidual — ids and wait only, no env or token', async (t) => {
    const built = await followUpSetup(t, { workerRetireWaitMs: 60 })
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.ended = new Promise<void>(() => {})
    const started = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'unkillable' })
    await app.dispatch.cancel(started.id)
    const entries = await waitFor(() => logsOf(built, 'dispatch.cancelResidual'), (list) => list.length === 1, 'the residual record')
    assert.deepEqual(entries, [{ dispatchId: started.id, botId: ada, waitMs: 60 }])
    assert.equal(/DSH_BOT_ROOMS|TOKEN|CLI_URL|password|secret/iu.test(JSON.stringify(entries)), false, 'no env entry or token enters the residual record')
    assert.equal(workers.opened[0]!.cancels.length, 1)
  })
})
