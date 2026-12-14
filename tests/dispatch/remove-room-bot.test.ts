/**
 * Design 002 S3 for `host/dispatch` through the real composition root: `cancelRoom` / `cancelBot` send
 * every `running` dispatch of the room / bot through the human cancel path (record `failed`, card
 * `terminated`, worker cancelled) and leave the rest alone; `purgeOrphans` deletes only the records
 * of rooms outside the set and releases the worker, its budget and its pending approvals; a sink
 * callback that lands after the record is gone is a no-op (failure-path table, the 「怀疑」 row).
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import type { ApprovalOutcome } from '../../shared/protocol/enums.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import type { Post } from '../../shared/domain/types.ts'
import { ScriptedBackend, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

interface Built {
  readonly app: BotRoomsApp
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly workers: FakeWorkers
  readonly worktree: FakeWorktree
}

async function setup(t: TestContext): Promise<Built> {
  const storage = await createHarness()
  const worktree = new FakeWorktree()
  const workers = new FakeWorkers()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const app = createApp(await storage.open(), { backendFor: () => new ScriptedBackend(), openWorker: workers.openWorker, worktree }, { log, sleep: async () => {} })
  await app.recover()
  t.after(async () => {
    await app.dispose()
    await storage.cleanup()
  })
  return { app, logs, workers, worktree }
}

let roomCounter = 0

async function room(built: Built, name: string, botIds: readonly string[]): Promise<string> {
  roomCounter += 1
  const room = await built.app.facade.rooms.create({ name: `room-${name}-${String(roomCounter)}`, memberIds: [...botIds], replyMode: 'mentions' })
  return room.id
}

async function bot(built: Built, name: string): Promise<string> {
  return (await built.app.facade.bots.create({ name, workingDirs: ['/repos/alpha'] })).id
}

/** Starts one worker; `workers.opened.at(-1)` is the fake it talks through. */
async function startWorker(built: Built, botId: string, roomId: string, task: string): Promise<string> {
  const dispatch = await built.app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task })
  return dispatch.id
}

const workerCard = async (app: BotRoomsApp, roomId: string, dispatchId: string): Promise<Post | undefined> =>
  (await app.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'worker')

const REQUEST = { callId: 'toolu_bash_1', toolName: 'Bash', reason: 'command: rm -rf /tmp/x', turnOpId: '' }

describe('dispatch removal (design 002 S3)', () => {
  it('cancelRoom: every running dispatch of the room fails through the cancel path (card terminated, worker cancelled); other rooms keep running and can still report', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const ada = await bot(built, 'Ada')
    const roomA = await room(built, 'a', [ada])
    const roomB = await room(built, 'b', [ada])
    const a1 = await startWorker(built, ada, roomA, 'job a1')
    const b1 = await startWorker(built, ada, roomB, 'job b1')
    const a2 = await startWorker(built, ada, roomA, 'job a2')
    assert.equal(app.facade.dispatch.list().filter((entry) => entry.state === 'running').length, 3)

    await app.dispatch.cancelRoom(roomA)

    for (const id of [a1, a2]) {
      const record = app.facade.dispatch.get(id)!
      assert.equal(record.state, 'failed')
      assert.match(record.reason ?? '', /room removed/u)
      assert.equal((await workerCard(app, roomA, id))?.card?.state, 'terminated')
    }
    assert.equal(app.facade.dispatch.get(b1)?.state, 'running', 'another room\'s dispatch is not touched')
    assert.equal((await workerCard(app, roomB, b1))?.card?.state, 'running')
    // workers.opened order: a1 (0), b1 (1), a2 (2).
    assert.deepEqual(workers.opened[0]!.cancels, ['cancelled by the human'])
    assert.deepEqual(workers.opened[2]!.cancels, ['cancelled by the human'])
    assert.deepEqual(workers.opened[1]!.cancels, [], 'the other room\'s worker was not cancelled')
    // The pool slots of the room are free again: a new dispatch of the bot is admitted.
    const b2 = await startWorker(built, ada, roomB, 'job b2')
    assert.equal(app.facade.dispatch.get(b2)?.state, 'running')
    await app.facade.dispatch.report(b1, { dispatchId: b1, outcome: 'succeeded', subject: 'done', body: 'all good.' })
    assert.equal(app.facade.dispatch.get(b1)?.state, 'succeeded')
    // Cancelling a room without running dispatches is a no-op.
    await app.dispatch.cancelRoom(await room(built, 'empty', [ada]))
  })

  it('cancelBot: the running dispatches of one bot fail, another bot\'s dispatch in the same room keeps running', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const ada = await bot(built, 'Ada')
    const bob = await bot(built, 'Bob')
    const roomId = await room(built, 'shared', [ada, bob])
    const forAda = await startWorker(built, ada, roomId, 'ada job')
    const forBob = await startWorker(built, bob, roomId, 'bob job')

    await app.dispatch.cancelBot(ada)

    assert.equal(app.facade.dispatch.get(forAda)?.state, 'failed')
    assert.match(app.facade.dispatch.get(forAda)?.reason ?? '', /bot removed/u)
    assert.equal((await workerCard(app, roomId, forAda))?.card?.state, 'terminated')
    assert.deepEqual(workers.opened[0]!.cancels, ['cancelled by the human'])
    assert.equal(app.facade.dispatch.get(forBob)?.state, 'running')
    assert.deepEqual(workers.opened[1]!.cancels, [])
    assert.equal(app.facade.dispatch.list().filter((entry) => entry.state === 'running').length, 1)
  })

  it('start reads the room and the bot again once the worktree is prepared: a removal in between fails the start (RoomNotFound / BotNotFound), leaves no record, opens no worker and gives the worktree back', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree } = built
    const ada = await bot(built, 'Ada')
    const lone = await bot(built, 'Lone')
    const roomA = await room(built, 'a', [ada])
    const roomB = await room(built, 'b', [ada])
    let release: () => void = () => undefined
    worktree.hold = new Promise<void>((resolve) => { release = resolve })

    const inA = app.facade.dispatch.start(ada, { roomId: roomA, repo: '/repos/alpha', task: 'late room' })
    const inB = app.facade.dispatch.start(lone, { roomId: roomB, repo: '/repos/alpha', task: 'late bot' })
    await waitFor(() => worktree.prepares.length, (n) => n === 2, 'both dispatches are inside `git worktree add`')
    // The room of the first goes (its R4 / R5 see no record yet); the bot of the second goes (B2–B4 ran).
    await app.facade.rooms.remove(roomA)
    await app.facade.bots.remove(lone)
    release()

    await assert.rejects(inA, (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RoomNotFound')
    await assert.rejects(inB, (error: unknown) => error instanceof Error && 'code' in error && error.code === 'BotNotFound')
    assert.equal(app.facade.dispatch.list().length, 0, 'no record was written for either')
    assert.equal(workers.opened.length, 0, 'no worker was opened')
    assert.equal(worktree.removals.length, 2, 'both worktrees went back')
    assert.deepEqual(worktree.removals, worktree.prepares.map((prepared) => `${prepared.repo}/.agents/worktrees/${prepared.branch.replaceAll('/', '-')}`))
    // The pool slots are free again: the surviving bot in the surviving room starts a worker normally.
    const next = await startWorker(built, ada, roomB, 'after')
    assert.equal(app.facade.dispatch.get(next)?.state, 'running')
    assert.equal(workers.opened.length, 1)
  })

  it('start whose worker card is dropped by the room gate (the room went after the record was created) fails open: never \'undefined\' as the post id, no worker, worktree back', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree, logs } = built
    const ada = await bot(built, 'Ada')
    const roomId = await room(built, 'a', [ada])
    // The room row vanishes right before the worker card is enqueued — after the second read of `start`.
    const enqueue: (cmd: RoomCommand, kind: 'user' | 'system') => Promise<unknown> = app.rooms.enqueue
    let removed = false
    app.rooms.enqueue = (cmd, kind) => {
      if (!removed && cmd.type === 'worker-card') {
        removed = true
        return app.storage.rooms.delete(roomId).then(() => enqueue(cmd, kind))
      }
      return enqueue(cmd, kind)
    }

    await assert.rejects(app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'no card' }), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'RoomNotFound')

    const record = app.storage.dispatches.list()[0]
    assert.ok(record !== undefined, 'the record existed when the card was refused, so it was failed open')
    assert.equal(record.state, 'failed')
    assert.match(record.reason ?? '', /room removed|dispatch start failed/u)
    assert.notEqual(record.progressPostId, 'undefined')
    assert.equal(workers.opened.length, 0, 'no worker')
    assert.equal(worktree.removals.length, 1, 'the worktree went back')
    assert.equal(logs.some((entry) => entry.event === 'dispatch.failed'), true)
  })

  it('purgeOrphans deletes only the records of rooms outside the set; a purged running dispatch releases its worker, budget and approvals, and late callbacks are no-ops', async (t) => {
    const built = await setup(t)
    const { app, workers, logs } = built
    const ada = await bot(built, 'Ada')
    const roomA = await room(built, 'a', [ada])
    const roomB = await room(built, 'b', [ada])
    const a1 = await startWorker(built, ada, roomA, 'orphan job')
    const b1 = await startWorker(built, ada, roomB, 'kept job')
    await app.dispatch.cancel(a1, 'not needed')
    assert.equal(app.facade.dispatch.get(a1)?.state, 'failed')
    // The kept worker asks for a permission; its card is pending.
    const raised: Promise<ApprovalOutcome> = workers.sink(1).onApproval(REQUEST)
    await waitFor(async () => (await app.facade.posts.page(roomB)).some((post) => post.card?.type === 'approval' && post.card.state === 'pending'), (pending) => pending, 'the worker approval card')

    assert.equal(await app.dispatch.purgeOrphans(new Set([roomB])), 1, 'only room A\'s record is an orphan')
    assert.equal(app.facade.dispatch.get(a1), undefined)
    assert.equal(app.facade.dispatch.get(b1)?.state, 'running', 'a room in the set keeps its records')
    assert.equal(app.facade.dispatch.list().length, 1)
    assert.equal(await app.dispatch.purgeOrphans(new Set([roomA, roomB])), 0)
    assert.deepEqual(workers.opened[0]!.cancels, ['cancelled by the human'], 'a purged terminal record has no worker to cancel')

    // Empty set: everything is an orphan. The running dispatch's worker is cancelled and its approval answered.
    assert.equal(await app.dispatch.purgeOrphans(new Set()), 1)
    assert.equal(app.facade.dispatch.get(b1), undefined)
    assert.deepEqual(workers.opened[1]!.cancels, ['room removed'])
    assert.equal(await raised, 'cancelled')
    assert.equal(app.facade.dispatch.list().length, 0)

    // Late callbacks for a deleted record: the sink's end-of-run status is a no-op, a report is UnknownDispatch, nothing is written.
    const postsBefore = (await app.facade.posts.page(roomB)).length
    assert.doesNotThrow(() => { workers.sink(1).onStatus({ kind: 'idle' }) })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    await assert.rejects(
      app.facade.dispatch.report(b1, { dispatchId: b1, outcome: 'succeeded', subject: 'late', body: 'too late.' }),
      (error: unknown) => (error as { code?: string }).code === 'UnknownDispatch',
    )
    assert.equal(app.facade.dispatch.get(b1), undefined, 'a report never brings the record back')
    assert.equal((await app.facade.posts.page(roomB)).length, postsBefore, 'no card patch for a dispatch that is gone')
    assert.equal(logs.some((entry) => entry.event === 'dispatch.settleFailed'), false)
    // The pool is free again: the bot can start a new worker.
    await startWorker(built, ada, roomB, 'after purge')
    assert.equal(app.facade.dispatch.list().filter((entry) => entry.state === 'running').length, 1)
  })
})

describe('dispatch start vs. removal (design 002 review)', () => {
  it('removing the room while the worker is still being opened: the worker that appears afterwards is cancelled and the worktree goes back', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree, logs } = built
    const ada = await bot(built, 'Ada')
    const roomA = await room(built, 'a', [ada])
    let release: () => void = () => undefined
    workers.holdOpen = new Promise<void>((resolve) => { release = resolve })
    const starting = app.facade.dispatch.start(ada, { roomId: roomA, repo: '/repos/alpha', task: 'slow to start' })
    const outcome = starting.then(() => 'resolved', (error: unknown) => `rejected:${String((error as { code?: string }).code)}`)
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the worker open began')
    // The record is `running` but no session is registered yet: a cancel that runs now finds nothing to cancel.
    assert.equal(app.facade.dispatch.list().filter((entry) => entry.state === 'running').length, 1)

    await app.facade.rooms.remove(roomA)
    assert.equal(app.facade.dispatch.list().length, 0, 'the removal purged the record')
    assert.deepEqual(workers.opened[0]!.cancels, [], 'there was no session to cancel when the room went')

    release()
    assert.equal(await outcome, 'rejected:UnknownDispatch', 'start reports a dispatch that no longer exists')
    assert.deepEqual(workers.opened[0]!.cancels, ['dispatch removed'], 'the worker that appeared after the removal is cancelled, not left running')
    assert.equal(worktree.removals.length, 1, 'its worktree went back, after the cancel')
    assert.equal(logs.some((entry) => entry.event === 'dispatch.cancelFailed'), false)
    assert.equal(logs.some((entry) => entry.event === 'dispatch.failed'), false, 'nothing was settled onto a record that is gone')
    // The pool slot is free: the bot can start a worker in a room that still exists.
    workers.holdOpen = undefined
    const roomB = await room(built, 'b', [ada])
    const after = await startWorker(built, ada, roomB, 'after the removal')
    assert.equal(app.facade.dispatch.get(after)?.state, 'running')
  })
})
