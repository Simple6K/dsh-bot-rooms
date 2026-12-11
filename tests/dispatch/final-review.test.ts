/**
 * Final host review (2026-12-11) for host/dispatch: the worker pool bound holds under concurrent
 * `start` calls (the slot is taken in memory before the `git worktree add` await, not counted from
 * records that do not exist yet), a dispatch whose worker never opened gives its worktree back, and
 * a progress flush racing `worker_done` loses no step (flushes are serialized per dispatch).
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createApp, type Log } from '../../host/app/index.ts'
import type { GitWorktree } from '../../host/ports.ts'
import { BackendOpenError } from '../../host/ports.ts'
import { ScriptedBackend, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

/** A worktree double whose `prepare` waits on a gate, so several starts overlap inside the await. */
class GatedWorktree extends FakeWorktree {
  gate: Promise<void> = Promise.resolve()
  pending = 0

  override async prepare(repo: string, branch: string): Promise<{ readonly path: string; readonly baseCommit: string }> {
    this.pending += 1
    await this.gate
    return super.prepare(repo, branch)
  }
}

async function setup(t: TestContext, worktree: GitWorktree, workers: FakeWorkers) {
  const storage = await createHarness()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = new ScriptedBackend()
  const app = createApp(await storage.open(), { backendFor: () => backend, openWorker: workers.openWorker, worktree }, { log, sleep: async () => {} })
  await app.recover()
  t.after(async () => {
    await app.dispose()
    await storage.cleanup()
  })
  const bot = await app.facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })
  const room = await app.facade.rooms.create({ name: 'pool', memberIds: [bot.id], replyMode: 'mentions' })
  return { app, logs, worktree, workers, botId: bot.id, roomId: room.id }
}

describe('final review · host/dispatch', () => {
  it('pool: four concurrent starts of one bot admit three — the fourth is TooManyWorkers before any worktree is made (slot reserved before the await)', async (t) => {
    const worktree = new GatedWorktree()
    const workers = new FakeWorkers()
    const { app, botId, roomId } = await setup(t, worktree, workers)
    let release: () => void = () => undefined
    worktree.gate = new Promise<void>((resolve) => { release = resolve })
    const starts = [1, 2, 3, 4].map((n) => app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: `task ${String(n)}` })
      .then((dispatch) => ({ ok: true as const, id: dispatch.id }), (error: unknown) => ({ ok: false as const, error })))
    await waitFor(() => worktree.pending, (n) => n === 3, 'three prepares in flight')
    release()
    const results = await Promise.all(starts)
    assert.equal(results.filter((result) => result.ok).length, 3)
    const refused = results.find((result) => !result.ok) as { readonly error: unknown }
    assert.ok(refused.error instanceof BotRoomsError && refused.error.code === 'TooManyWorkers', String(refused.error))
    assert.equal(worktree.prepares.length, 3, 'the refused start never reached git')
    assert.equal(app.facade.dispatch.list(botId).filter((dispatch) => dispatch.state === 'running').length, 3)
    assert.equal(worktree.removals.length, 0, 'running dispatches keep their worktrees')
  })

  it('a dispatch whose worker never opened gives its worktree back; the record and the card are failed', async (t) => {
    const worktree = new FakeWorktree()
    const workers = new FakeWorkers()
    const { app, botId, roomId, logs } = await setup(t, worktree, workers)
    workers.failNextWith = new BackendOpenError('config', false, 'agent cannot run workers')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 'nope' }), /agent cannot run workers/u)
    assert.equal(worktree.prepares.length, 1)
    assert.equal(app.facade.dispatch.list(botId).length, 1)
    const failed = app.facade.dispatch.list(botId)[0]!
    assert.equal(failed.state, 'failed')
    assert.deepEqual(worktree.removals, [failed.worktreePath], 'the worktree of a dispatch that never ran is removed')
    const card = (await app.facade.posts.page(roomId)).find((post) => post.card?.type === 'worker')
    assert.equal(card?.card?.state, 'failed')
    assert.equal(workers.opened.length, 0)
    assert.ok(logs.some((entry) => entry.event === 'dispatch.failed'))
  })

  it('a progress flush racing worker_done keeps every step (flushes are serialized per dispatch)', async (t) => {
    const worktree = new FakeWorktree()
    const workers = new FakeWorkers()
    const { app, botId, roomId } = await setup(t, worktree, workers)
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 'racy' })
    const sink = workers.sink(0)
    // Steps buffered; then the coalescing timer fires while report() flushes at the same time.
    for (const text of ['one', 'two', 'three']) await sink.onProgress({ at: Date.now(), text })
    await new Promise((resolve) => { setTimeout(resolve, 1_050) })
    await sink.onProgress({ at: Date.now(), text: 'late' })
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'done', body: '' })
    await waitFor(() => app.facade.posts.page(roomId), (posts) => posts.some((post) => post.card?.type === 'worker' && post.card.state === 'done'), 'done card')
    const card = (await app.facade.posts.page(roomId)).find((post) => post.card?.type === 'worker')!
    const steps = card.card?.type === 'worker' ? (card.card.steps ?? []).map((step) => step.text) : []
    assert.deepEqual(steps, ['one', 'two', 'three', 'late'])
  })
})
