/**
 * host/dispatch (S6, design 3.4 `DispatchFacade`, I8, A4.1 progress card chain, A5 F10–F14):
 * the guards of `start`, the worker card, the coalesced `card-patch` writes, the once-only
 * `worker_done`, the item wake after a report, open failures, a worker that ends without a report
 * (`unknown`), the F12 budget, startup recovery and disposal. Real composition root over the
 * storage double; fake git worktree and fake workers (`./helpers.ts`) — plus one case on real git: a dispatch from
 * a session worktree is placed beside it, under the main repository root (design 011 N12).
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, symlinkSync, rmSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createCliDispatcher } from '../../host/cli/index.ts'
import { createGitWorktree } from '../../host/backends/git/index.ts'
import type { Step } from '../../shared/domain/types.ts'
import { BackendOpenError } from '../../host/ports.ts'
import { commandId, ScriptedBackend, waitFor } from '../helpers/app-harness.ts'
import { createApiService } from '../../host/api/service.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

interface Built {
  readonly app: BotRoomsApp
  readonly backend: ScriptedBackend
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly worktree: FakeWorktree
  readonly workers: FakeWorkers
}

async function setup(t: TestContext, options: { readonly worktree?: boolean; readonly workers?: boolean; readonly workerRunMaxMs?: number } = {}): Promise<Built> {
  const storage = await createHarness()
  const worktree = new FakeWorktree()
  const workers = new FakeWorkers()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = new ScriptedBackend()
  const openWorker = options.workers === false ? undefined : workers.openWorker
  const app = createApp(await storage.open(), {
    backendFor: () => backend,
    openWorker,
    worktree: options.worktree === false ? undefined : worktree,
  }, { log, sleep: async () => {}, ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }) })
  await app.recover()
  t.after(async () => {
    await app.dispose()
    await storage.cleanup()
  })
  return { app, backend, logs, worktree, workers }
}

async function roomWithBot(app: BotRoomsApp, name: string, workingDirs: string[] = ['/repos/alpha']) {
  const bot = await app.facade.bots.create({ name, workingDirs })
  const room = await app.facade.rooms.create({ name: `room-${name}`, memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, roomId: room.id }
}

const workerCard = async (app: BotRoomsApp, roomId: string, dispatchId: string) =>
  (await app.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'worker')

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

describe('host/dispatch', () => {
  it('a direct reply cannot finish a task that still has a running worker', async t => {
    const { app, backend } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    backend.script = async () => {
      await app.dispatch.start(botId, { roomId, task: 'still running' })
      return 'The worker has started.'
    }
    await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada run', commandId: commandId() })
    await waitFor(() => app.turns.list()[0], turn => turn?.state === 'done' && turn.handoffEvaluated)
    await app.rooms.recoverItemProgress()
    const item = app.items.list()[0]!
    assert.equal(app.dispatch.openWorkOf(item.id).workers.length, 1)
    assert.equal(item.status, 'working')
  })

  it('cancelling a linked worker after a direct reply never auto-closes the item on progress recovery or restart', async t => {
    const storage = await createHarness()
    const workers = new FakeWorkers()
    const backend = new ScriptedBackend()
    const build = async (): Promise<BotRoomsApp> => {
      const app = createApp(await storage.open(), {
        backendFor: () => backend,
        openWorker: workers.openWorker,
        worktree: new FakeWorktree(),
      }, { sleep: async () => {} })
      await app.recover()
      return app
    }
    t.after(async () => { await storage.cleanup() })
    const first = await build()
    const { botId, roomId } = await roomWithBot(first, 'Ada')
    let dispatchId: string | undefined
    backend.script = async (_botId, input) => {
      if (input.trigger.kind === 'post') {
        const started = await first.dispatch.start(botId, { roomId, task: 'cancel after reply' })
        dispatchId = started.id
        return 'The worker has started.'
      }
      return 'Acknowledged.'
    }
    await first.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada run', commandId: commandId() })
    await waitFor(() => first.turns.list().find(turn => turn.trigger.kind === 'post'), turn => turn?.state === 'done' && turn.handoffEvaluated)
    const item = first.items.list()[0]!
    assert.ok(dispatchId !== undefined)
    assert.equal(first.dispatch.get(dispatchId)?.itemId, item.id)
    assert.equal(item.status, 'working')
    await first.dispatch.cancel(dispatchId, 'stopped by human')
    assert.equal(first.items.events(item.id).some(e => e.kind === 'commented'), false)
    assert.equal(first.dispatch.openWorkOf(item.id).workers.length, 0)
    await first.rooms.recoverItemProgress()
    assert.equal(first.items.get(item.id)?.status, 'working')
    await first.dispose()

    const second = await build()
    assert.equal(second.items.get(item.id)?.status, 'working')
    await second.dispose()
  })

  it('a linked dispatch that cancels or fails before the turn ends does not auto-close the item on text reply', async t => {
    const { app, backend, workers } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    let cancelledId: string | undefined
    backend.script = async (_botId, input) => {
      if (input.trigger.kind === 'post') {
        const started = await app.dispatch.start(botId, { roomId, task: 'cancelled before reply' })
        cancelledId = started.id
        await app.dispatch.cancel(started.id, 'cancelled early')
        return 'Worker was cancelled before reply.'
      }
      return 'Acknowledged.'
    }
    await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada run cancel', commandId: commandId() })
    await waitFor(() => app.turns.list().find(turn => turn.trigger.kind === 'post'), turn => turn?.state === 'done' && turn.handoffEvaluated)
    const cancelledItem = app.items.list()[0]!
    assert.ok(cancelledId !== undefined)
    assert.equal(app.dispatch.get(cancelledId)?.itemId, cancelledItem.id)
    assert.equal(app.dispatch.get(cancelledId)?.state, 'failed')
    assert.equal(app.items.events(cancelledItem.id).some(e => e.kind === 'commented'), false)
    assert.equal(app.dispatch.openWorkOf(cancelledItem.id).workers.length, 0)
    assert.equal(cancelledItem.status, 'working')
    await app.rooms.recoverItemProgress()
    assert.equal(app.items.get(cancelledItem.id)?.status, 'working')

    // Also cover a dispatch whose openWorker fails before the turn ends (no noteItem written).
    const { botId: beaId, roomId: room2Id } = await roomWithBot(app, 'Bea')
    workers.failNextWith = new BackendOpenError('spawn', true, 'spawn failed')
    backend.script = async (_botId, input) => {
      if (input.trigger.kind === 'post') {
        await assert.rejects(app.dispatch.start(beaId, { roomId: room2Id, task: 'fails to open' }), /spawn failed/)
        return 'Worker failed to start.'
      }
      return 'Acknowledged.'
    }
    const post2 = await app.facade.rooms.post({ roomId: room2Id, authorId: 'human', text: '@Bea run fail', commandId: commandId() })
    await waitFor(
      () => app.turns.list().find(turn => turn.trigger.kind === 'post' && turn.trigger.postId === post2.post.id),
      turn => turn?.state === 'done' && turn.handoffEvaluated,
    )
    const failedItem = app.items.list(room2Id)[0]!
    assert.equal(app.items.events(failedItem.id).some(e => e.kind === 'commented'), false)
    assert.equal(app.dispatch.openWorkOf(failedItem.id).workers.length, 0)
    assert.equal(failedItem.status, 'working')
    await app.rooms.recoverItemProgress()
    assert.equal(app.items.get(failedItem.id)?.status, 'working')
  })

  it('auto-links one turn, blocks cancellation during prepare and skips ambiguous forks', async t => {
    const { app, backend, logs, worktree } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    backend.forkable = true
    backend.script = () => new Promise(() => {})
    const post = () => app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada run', commandId: commandId() })
    await post()
    await waitFor(() => backend.deliveries.length, n => n === 1)
    const item = app.items.list()[0]!
    const gate = Promise.withResolvers<void>()
    worktree.hold = gate.promise
    const opening = app.dispatch.start(botId, { roomId, task: 'one' })
    await waitFor(() => worktree.prepares.length, n => n === 1)
    await assert.rejects(app.items.transition(item.id, 'canceled', { kind: 'human' }), /ItemHasOpenWork/u)
    assert.equal(await app.items.reclaim(item.id), false)
    gate.resolve()
    assert.equal((await opening).itemId, item.id)
    assert.equal(app.items.events(item.id).some(e => e.kind === 'linked'), false)
    await post()
    await waitFor(() => backend.deliveries.length, n => n === 2)
    assert.equal((await app.dispatch.start(botId, { roomId, task: 'two' })).itemId, undefined)
    assert.ok(logs.some(l => l.event === 'dispatch.linkSkipped' && l.data.reason === 'ambiguous'))
  })

  it('CLI dispatch with a fork identity links to the fork item when trunk and fork are both delivered', async t => {
    const { app, backend, logs } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    backend.forkable = true
    backend.script = () => new Promise(() => {})
    const first = await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada trunk work', commandId: commandId() })
    await waitFor(() => backend.deliveries.length, n => n === 1)
    const second = await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada fork work', commandId: commandId() })
    await waitFor(() => backend.deliveries.length, n => n === 2)
    const forkTurnOpId = second.turns[0]!.operationId
    const trunkItem = app.items.list(roomId).find(item => item.sourcePostId === first.post.id)!
    const forkItem = app.items.list(roomId).find(item => item.sourcePostId === second.post.id)!
    assert.notEqual(trunkItem.id, forkItem.id)
    const cli = createCliDispatcher({ app })
    const started = await cli('dispatch', { botId, roomId, task: 'fork worker' }, { botId, roomId, turnOpId: forkTurnOpId, dispatchId: undefined }) as { readonly dispatchId: string }
    assert.equal(app.dispatch.get(started.dispatchId)?.itemId, forkItem.id)
    assert.equal(logs.some(l => l.event === 'dispatch.linkSkipped'), false)
  })

  it('start: worktree → record → worker card → openWorker(worktree cwd, dispatchId); the card is linked to the dispatch', async (t) => {
    const { app, logs, worktree, workers } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 'fix the flaky test' })
    assert.equal(dispatch.state, 'running')
    assert.equal(dispatch.branch, `bot-rooms/${dispatch.id}`)
    assert.equal(dispatch.baseCommit, worktree.baseCommit)
    assert.deepEqual(worktree.prepares, [{ repo: '/repos/alpha', branch: `bot-rooms/${dispatch.id}` }])
    assert.equal(workers.opened.length, 1)
    const opened = workers.opened[0]!
    assert.equal(opened.input.bot.id, botId)
    assert.equal(opened.input.cwd, dispatch.worktreePath, 'the worker cwd is the worktree, never the home (R6)')
    assert.equal(opened.worker.worktreePath, dispatch.worktreePath)
    assert.equal(opened.worker.task, 'fix the flaky test')
    assert.equal(opened.worker.dispatchId, dispatch.id)
    const card = (await workerCard(app, roomId, dispatch.id))!
    assert.equal(card.author.kind === 'bot' && card.author.botId === botId, true)
    assert.deepEqual(card.card, { type: 'worker', state: 'running', task: 'fix the flaky test', branch: dispatch.branch })
    assert.equal(app.storage.dispatches.get(dispatch.id)?.progressPostId, card.id)
    assert.ok(logs.some((entry) => entry.event === 'dispatch.start' && entry.data.dispatchId === dispatch.id))
  })

  it('start guards (design 003 N4): repo omitted → the room directory, else the bot first directory; explicit repo outside both → NotYourRepo; no directory anywhere → NoDefaultWorkingDir; unknown bot / room', async (t) => {
    const { app, workers } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/other', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    await assert.rejects(app.facade.dispatch.start('bot-nope', { roomId, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'BotNotFound')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId: 'room-nope', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'RoomNotFound')
    assert.equal(workers.opened.length, 0)
    // A bot without a directory in a room without one has nothing to dispatch into.
    const bare = await app.facade.bots.create({ name: 'Bare', workingDirs: [] })
    await app.facade.rooms.addMember(roomId, bare.id)
    await assert.rejects(app.facade.dispatch.start(bare.id, { roomId, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NoDefaultWorkingDir')
    // A room without a directory falls back to the bot's own first directory.
    const own = await app.facade.dispatch.start(botId, { roomId, task: 'use my own' })
    assert.equal(own.repo, '/repos/alpha', 'repo omitted → the bot\'s first directory when the room has none')
    await app.facade.rooms.setDefaultWorkingDir(roomId, '/repos/default')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, task: 'use the default' })
    assert.equal(dispatch.repo, '/repos/default')
    // The room's directory is a valid explicit repo even when it is not among the bot's own.
    const explicit = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/default', task: 'the room directory, named' })
    assert.equal(explicit.repo, '/repos/default')
    // Relaxed 2026-12-18: a repository below the room's directory, or below one of the bot's own, is allowed;
    // a sibling that merely shares the prefix, a path outside every root, and a `..` escape are not.
    await app.facade.rooms.setDefaultWorkingDir(roomId, '/repos/default/')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/default2/x', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/default/../../etc', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    // (Ada already runs three workers — the per-bot pool — so the positive cases go through other bots.)
    const belowRoom = await app.facade.dispatch.start(bare.id, { roomId, repo: '/repos/default/sub/repo', task: 'below the room directory' })
    assert.equal(belowRoom.repo, '/repos/default/sub/repo')
    const grace = await app.facade.bots.create({ name: 'Grace', workingDirs: ['/repos/alpha/'] })
    await app.facade.rooms.addMember(roomId, grace.id)
    const belowOwn = await app.facade.dispatch.start(grace.id, { roomId, repo: '/repos/alpha/nested', task: 'below the bot own directory' })
    assert.equal(belowOwn.repo, '/repos/alpha/nested')
    assert.equal(dispatch.branch, `bot-rooms/${dispatch.id}`)
  })

  it('design 011 N12: a session with a worktree → the default repo is the worktree ROOT (the sub-path variant included); an explicit repo inside any session worktree → NotYourRepo', async (t) => {
    const { app, worktree } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada', ['/repos/alpha'])
    const sessionWorktree = '/repos/alpha/.agents/worktrees/bot-rooms-bot_x-0123456789ab'
    await app.storage.backends.replace(botId, { botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: 'sess-1', worktreePath: sessionWorktree }] })
    const dispatch = await app.facade.dispatch.start(botId, { roomId, task: 'branch from my own copy' })
    assert.equal(dispatch.repo, sessionWorktree, 'not the room directory: the bot\'s commits live in its worktree')
    assert.deepEqual(worktree.prepares[0], { repo: sessionWorktree, branch: `bot-rooms/${dispatch.id}` }, 'the worker\'s worktree is created from the session worktree root')
    // An explicit repo inside the session worktree (its root included) is refused — it would vanish with the session's copy.
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: sessionWorktree, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: `${sessionWorktree}/sub`, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    // Another bot's worktree counts too, and the parent `.agents/worktrees` is not inside any of them.
    const other = await app.facade.bots.create({ name: 'Grace', workingDirs: ['/repos/alpha'] })
    await app.facade.rooms.addMember(roomId, other.id)
    const otherWorktree = '/repos/alpha/.agents/worktrees/bot-rooms-bot_y-0123456789ab'
    await app.storage.backends.replace(other.id, { botId: other.id, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: 'sess-2', worktreePath: otherWorktree }] })
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: otherWorktree, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    assert.equal(app.storage.dispatches.list().length, 1, 'nothing else was dispatched')
  })

  it('design 011 N12 (real git): a dispatch from a session worktree is based on the copy\'s HEAD but placed BESIDE it under the main repository root — removing the session copy leaves the worker\'s directory and the worktree list intact', async (t) => {
    const storage = await createHarness()
    const repo = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-n12-git-')))
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const log: Log = (event, data) => { logs.push({ event, data }) }
    const worktree = createGitWorktree({ log })
    const workers = new FakeWorkers()
    const app = createApp(await storage.open(), { backendFor: () => new ScriptedBackend(), openWorker: workers.openWorker, worktree }, { log, sleep: async () => {} })
    await app.recover()
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
      await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })
    await git(repo, ['init', '-q'])
    await writeFile(join(repo, 'README.md'), 'hello\n')
    await git(repo, ['add', '-A'])
    await git(repo, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '-m', 'init'])
    const mainHead = await git(repo, ['rev-parse', 'HEAD'])
    const { botId, roomId } = await roomWithBot(app, 'Ada', [repo])
    // The session's copy, as `host/turns` makes it, with a commit only the copy has.
    const session = await worktree.prepare(repo, `bot-rooms/${botId}-0123456789ab`)
    await writeFile(join(session.path, 'note.txt'), 'bot work\n')
    await git(session.path, ['add', '-A'])
    await git(session.path, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '-m', 'bot work'])
    const sessionHead = await git(session.path, ['rev-parse', 'HEAD'])
    assert.notEqual(sessionHead, mainHead)
    await app.storage.backends.replace(botId, { botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: 'sess-1', worktreePath: session.path }] })

    const dispatch = await app.facade.dispatch.start(botId, { roomId, task: 'branch from my own copy' })
    assert.equal(dispatch.repo, session.path, 'the base repository is the session copy')
    assert.equal(dispatch.baseCommit, sessionHead, 'the worker branches from the copy\'s HEAD, not the main checkout\'s')
    assert.equal(workers.opened[0]?.input.cwd, dispatch.worktreePath)
    assert.ok(dispatch.worktreePath.startsWith(`${repo}/.agents/worktrees/`), 'the worker\'s directory is under the MAIN repository root')
    assert.ok(!dispatch.worktreePath.startsWith(`${session.path}/`), 'never inside the session copy')
    assert.equal(await git(dispatch.worktreePath, ['rev-parse', 'HEAD']), sessionHead, 'the worker sees the session\'s commit')

    // The session's copy goes the way clearHistory / removeMember / a removed room or bot make it go (directory, not branch).
    await worktree.remove(session.path)
    assert.ok(existsSync(dispatch.worktreePath), 'the worker\'s directory survived the session copy\'s removal')
    assert.equal(await git(dispatch.worktreePath, ['rev-parse', 'HEAD']), sessionHead, 'and is still a worktree of the repository')
    const list = await git(repo, ['worktree', 'list', '--porcelain'])
    assert.ok(list.split('\n').includes(`worktree ${dispatch.worktreePath}`), 'still listed')
    assert.ok(!list.includes('prunable'), 'no stale entry left behind')
    assert.equal(list.split('\n').filter((line) => line.startsWith('worktree ')).length, 2, 'the main checkout and the worker\'s')
    // The worker's directory goes back through the same adapter: `remove` resolves the owning repository for a sibling path.
    await worktree.remove(dispatch.worktreePath)
    assert.equal(existsSync(dispatch.worktreePath), false)
    assert.equal((await git(repo, ['worktree', 'list', '--porcelain'])).split('\n').filter((line) => line.startsWith('worktree ')).length, 1)
  })

  it('design 011 N12 / L26: every side of the whitelist is realpath\'ed — a repo spelled through a symlink to the room directory is allowed below it, and refused inside a session worktree however it is spelled', async (t) => {
    const { app } = await setup(t)
    const real = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-n12-')))
    const link = `${real}-link`
    symlinkSync(real, link)
    t.after(async () => { rmSync(link, { force: true }); await rm(real, { recursive: true, force: true }) })
    const { botId, roomId } = await roomWithBot(app, 'Ada', [link])
    const sessionWorktree = `${real}/.agents/worktrees/bot-rooms-bot_x-0123456789ab`
    await app.storage.backends.replace(botId, { botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: 'sess-1', worktreePath: sessionWorktree }] })
    // The model spells the session worktree through the link; as strings it is not inside the realpath'ed row path.
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: `${link}/.agents/worktrees/bot-rooms-bot_x-0123456789ab`, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: `${link}/.agents/worktrees/bot-rooms-bot_x-0123456789ab/sub`, task: 't' }), (error: unknown) => (error as { code?: string }).code === 'NotYourRepo')
    // A repository below the room directory is the bot\'s however it spells the way there.
    const below = await app.facade.dispatch.start(botId, { roomId, repo: `${link}/sub`, task: 'below the room directory' })
    assert.equal(below.repo, `${link}/sub`, 'the repo is kept as written')
  })

  it('pool: 3 per bot and 8 global → TooManyWorkers; the 4th is refused before any worktree is made', async (t) => {
    const { app, worktree } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const other = await app.facade.bots.create({ name: 'Grace', workingDirs: ['/repos/beta'] })
    await app.facade.rooms.addMember(roomId, other.id)
    for (let index = 0; index < 3; index += 1) await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: `job ${String(index)}` })
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 'job 4' }), (error: unknown) => (error as { code?: string }).code === 'TooManyWorkers')
    for (let index = 0; index < 3; index += 1) await app.facade.dispatch.start(other.id, { roomId, repo: '/repos/beta', task: `job ${String(index)}` })
    const third = await app.facade.bots.create({ name: 'Hopper', workingDirs: ['/repos/gamma'] })
    await app.facade.rooms.addMember(roomId, third.id)
    for (let index = 0; index < 2; index += 1) await app.facade.dispatch.start(third.id, { roomId, repo: '/repos/gamma', task: `job ${String(index)}` })
    assert.equal(worktree.prepares.length, 8)
    const fourth = await app.facade.bots.create({ name: 'Ida', workingDirs: ['/repos/delta'] })
    await app.facade.rooms.addMember(roomId, fourth.id)
    await assert.rejects(app.facade.dispatch.start(fourth.id, { roomId, repo: '/repos/delta', task: 'job 9' }), (error: unknown) => (error as { code?: string }).code === 'TooManyWorkers' && /global/u.test(String(error)))
    assert.equal(worktree.prepares.length, 8, 'the global refusal happens before any worktree is made')
    assert.equal(app.facade.dispatch.list().filter((entry) => entry.state === 'running').length, 8)
  })

  it('F10 / F11: a failing git worktree add fails before any record, card or worker exists', async (t) => {
    const { app, worktree, workers } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    worktree.failPrepare = new (await import('../../host/ports.ts')).WorktreeFailed('fatal: branch already exists')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' }), /branch already exists/)
    assert.equal(app.facade.dispatch.list().length, 0)
    assert.equal((await app.facade.posts.page(roomId)).length, 0)
    assert.equal(workers.opened.length, 0)
  })

  it('no worktree backend → WorktreeFailed; no worker backend → the dispatch and card fail with BackendUnavailable', async (t) => {
    const noGit = await setup(t, { worktree: false })
    const a = await roomWithBot(noGit.app, 'Ada')
    await assert.rejects(noGit.app.facade.dispatch.start(a.botId, { roomId: a.roomId, repo: '/repos/alpha', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'WorktreeFailed')
    const noWorker = await setup(t, { workers: false })
    const b = await roomWithBot(noWorker.app, 'Bea')
    await assert.rejects(noWorker.app.facade.dispatch.start(b.botId, { roomId: b.roomId, repo: '/repos/alpha', task: 't' }), (error: unknown) => (error as { code?: string }).code === 'BackendUnavailable')
    const failed = noWorker.app.facade.dispatch.list()[0]!
    assert.equal(failed.state, 'failed')
    assert.equal(failed.reason, 'no worker backend')
    assert.equal((await workerCard(noWorker.app, b.roomId, failed.id))?.card?.state, 'failed')
  })

  it('F3 / F4 shape: an openWorker rejection fails the dispatch and its card, rethrows, and leaves no live worker', async (t) => {
    const { app, workers, logs } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    workers.failNextWith = new BackendOpenError('spawn', true, 'spawn failed')
    await assert.rejects(app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' }), /spawn failed/)
    const failed = app.facade.dispatch.list()[0]!
    assert.equal(failed.state, 'failed')
    assert.match(failed.reason ?? '', /worker open failed/)
    assert.equal((await workerCard(app, roomId, failed.id))?.card?.state, 'failed')
    assert.ok(logs.some((entry) => entry.event === 'dispatch.failed'))
    await assert.rejects(app.facade.dispatch.progress(failed.id, { at: 0, text: 'late' }), (error: unknown) => (error as { code?: string }).code === 'AlreadyReported')
  })

  it('A4.1 progress chain: steps coalesce into one card-patch per second and the buffered tail is flushed by worker_done', async (t) => {
    const { app } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' })
    await app.facade.dispatch.progress(dispatch.id, { at: 1, text: 'cloning' })
    await app.facade.dispatch.progress(dispatch.id, { at: 2, text: 'running tests' })
    await app.facade.dispatch.progress(dispatch.id, { at: 3, text: 'fixing' })
    // ≥ 1 s per card: nothing is written before the window passes.
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    const stepsOf = async (): Promise<readonly Step[] | undefined> => {
      const card = (await workerCard(app, roomId, dispatch.id))?.card
      return card?.type === 'worker' ? card.steps : undefined
    }
    assert.equal(await stepsOf(), undefined, 'nothing is written before the window passes')
    const withSteps = await waitFor(stepsOf, (steps) => steps !== undefined && steps.length === 3, 'coalesced steps')
    assert.deepEqual(withSteps?.map((step) => step.text), ['cloning', 'running tests', 'fixing'])
    await app.facade.dispatch.progress(dispatch.id, { at: 4, text: 'done' })
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'fixed', body: 'a\nb\nc' })
    const card = (await workerCard(app, roomId, dispatch.id))!
    assert.equal(card.card?.state, 'done')
    assert.ok(card.card?.type === 'worker')
    assert.deepEqual(card.card.steps?.map((step) => step.text), ['cloning', 'running tests', 'fixing', 'done'], 'report flushes the pending step before settling')
    assert.equal(app.facade.dispatch.get(dispatch.id)?.state, 'succeeded')
    assert.equal(app.facade.dispatch.get(dispatch.id)?.reason, 'a\nb\nc')
    assert.equal(app.storage.dispatches.get(dispatch.id)?.settledAt !== undefined, true)
  })

  it('I8 / F13: worker_done takes effect once; a second report is AlreadyReported; progress after it too; invalid outcome → InvalidOutcome; subject infers the legacy outcome', async (t) => {
    const { app, workers, logs } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const first = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' })
    await assert.rejects(app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 's', body: 'b', outcome: 'maybe' }), (error: unknown) => (error as { code?: string }).code === 'InvalidOutcome')
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'all green', body: '' })
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'succeeded', 'a plain subject reads as succeeded')
    await assert.rejects(app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'again', body: '' }), (error: unknown) => (error as { code?: string }).code === 'AlreadyReported')
    await assert.rejects(app.facade.dispatch.progress(first.id, { at: 0, text: 'late' }), (error: unknown) => (error as { code?: string }).code === 'AlreadyReported')
    await assert.rejects(app.facade.dispatch.report('disp-nope', { dispatchId: 'disp-nope', subject: 's', body: '' }), (error: unknown) => (error as { code?: string }).code === 'UnknownDispatch')
    await assert.rejects(app.facade.dispatch.progress('disp-nope', { at: 0, text: 'x' }), (error: unknown) => (error as { code?: string }).code === 'UnknownDispatch')
    const second = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't2' })
    await app.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'Failed: tests still red', body: 'why' })
    assert.equal(app.facade.dispatch.get(second.id)?.state, 'failed')
    assert.equal((await workerCard(app, roomId, second.id))?.card?.state, 'failed')
    assert.ok(logs.some((entry) => entry.event === 'dispatch.done' && entry.data.state === 'failed'))
    assert.equal(workers.opened.length, 2, 'the finished worker is released (a later start gets a fresh one)')
  })

  it('A5: worker_done on a dispatch linked to an item appends a commented event that wakes the owner bot; the bot then replies in the room', async (t) => {
    const { app, backend } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const item = await app.facade.items.create({ roomId, ownerBotId: botId, title: 'ship it', actor: { kind: 'human' } })
    // Drain the wake the item creation itself owed before the worker runs.
    await waitFor(() => backend.deliveries.length, (count) => count === 1, 'creation wake')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't', itemId: item.id })
    assert.equal(app.facade.dispatch.get(dispatch.id)?.itemId, item.id)
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'fixed', body: 'did, found, remains' })
    const events = app.facade.items.events(item.id)
    const commented = events.filter((event) => event.kind === 'commented')
    assert.equal(commented.length, 1)
    assert.equal(commented[0]?.actor.kind, 'system')
    assert.equal(commented[0]?.data.dispatchId, dispatch.id)
    assert.equal(commented[0]?.data.outcome, 'succeeded')
    assert.equal(commented[0]?.data.note, 'worker succeeded: fixed')
    // ADR-8: the event owes a mail → the pump posts a wake → the owner bot gets a wake turn.
    const delivery = (await waitFor(() => backend.deliveries, (all) => all.length === 2, 'wake turn')).at(-1)!
    assert.equal(delivery.botId, botId)
    assert.equal(delivery.input.trigger.kind, 'wake')
    assert.ok(delivery.input.body.includes('ship it'), 'the wake body names the item')
    assert.ok(delivery.input.body.includes('worker succeeded: fixed'), 'and the worker note')
    // The pump marks the mail `sent` only after the wake command has resolved, i.e. after the reservation that starts this delivery: the flag trails it by a beat (same ordering F-9 met).
    await waitFor(() => app.facade.items.events(item.id).find((event) => event.kind === 'commented')?.mail?.state, (state) => state === 'sent', 'the mailed event is marked sent')
  })

  it('A closed item is not woken by its worker (I6 forced close); a failing item note surfaces as a system post', async (t) => {
    const { app, backend } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const item = await app.facade.items.create({ roomId, ownerBotId: botId, title: 'closed first', actor: { kind: 'human' } })
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't', itemId: item.id })
    await app.facade.items.transition(item.id, 'canceled', { kind: 'human' }, 'not needed', true)
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'fixed', body: '' })
    assert.equal(app.facade.items.events(item.id).filter((event) => event.kind === 'commented').length, 0)
    assert.equal(app.facade.dispatch.get(dispatch.id)?.state, 'succeeded', 'the report itself still settles')
    // The human's forced close still wakes the owner (status change, ADR-8); the worker does not add a third.
    assert.equal(backend.deliveries.length, 2)
    assert.equal(backend.deliveries.some((entry) => entry.input.body.includes('worker succeeded')), false)
  })

  it('F14: a worker whose run ends without a report (sink idle) or crashes (sink error) becomes unknown with an unknown card; after a report the status is a no-op', async (t) => {
    const { app, workers, logs } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const idle = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't1' })
    workers.sink(0).onStatus({ kind: 'open' })
    assert.equal(app.facade.dispatch.get(idle.id)?.state, 'running', 'open changes nothing')
    workers.sink(0).onStatus({ kind: 'idle' })
    await waitFor(() => app.facade.dispatch.get(idle.id)?.state, (state) => state === 'unknown', 'unknown after idle')
    assert.match(app.facade.dispatch.get(idle.id)?.reason ?? '', /without worker_done/)
    // Same ordering as F12: the record is settled before the card patch reaches the executor.
    await waitFor(async () => (await workerCard(app, roomId, idle.id))?.card?.state, (state) => state === 'unknown', 'unknown card')
    const crashed = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't2' })
    workers.sink(1).onStatus({ kind: 'error', reason: 'exit 3' })
    await waitFor(() => app.facade.dispatch.get(crashed.id)?.state, (state) => state === 'unknown', 'unknown after crash')
    assert.match(app.facade.dispatch.get(crashed.id)?.reason ?? '', /exit 3/)
    assert.ok(logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.state === 'unknown'))
    // The human decides: "mark failed" is a transition through report? No — report needs running; the record stays unknown until re-dispatch.
    await assert.rejects(app.facade.dispatch.report(crashed.id, { dispatchId: crashed.id, subject: 'late', body: '' }), (error: unknown) => (error as { code?: string }).code === 'AlreadyReported')
    const reported = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't3' })
    await app.facade.dispatch.report(reported.id, { dispatchId: reported.id, subject: 'done', body: '' })
    workers.sink(2).onStatus({ kind: 'idle' })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(app.facade.dispatch.get(reported.id)?.state, 'succeeded', 'a status after the report never reopens it')
    assert.equal((await workerCard(app, roomId, reported.id))?.card?.state, 'done')
    assert.deepEqual(app.dispatch.openWorkOf('item-none'), { workers: [] })
  })

  it('I6 close guard: while the dispatch runs the owner cannot close the item (ItemHasOpenWork with the live worker); a human may force', async (t) => {
    const { app } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const item = await app.facade.items.create({ roomId, ownerBotId: botId, title: 'guarded', actor: { kind: 'human' } })
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't', itemId: item.id })
    assert.deepEqual(app.dispatch.openWorkOf(item.id), { workers: [{ dispatchId: dispatch.id, state: 'working' }] })
    await assert.rejects(app.facade.items.transition(item.id, 'done', { kind: 'bot', botId }), (error: unknown) => (error as { code?: string }).code === 'ItemHasOpenWork')
    await assert.rejects(app.facade.items.transition(item.id, 'canceled', { kind: 'human' }), (error: unknown) => (error as { code?: string }).code === 'ItemHasOpenWork')
    await app.facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'failed', body: '', outcome: 'failed' })
    assert.deepEqual(app.dispatch.openWorkOf(item.id), { workers: [] })
    await app.facade.items.transition(item.id, 'canceled', { kind: 'human' }, 'forced')
    assert.equal(app.facade.items.get(item.id)?.status, 'canceled')
  })

  it('F12: the budget cancels the worker and fails the dispatch with a terminated card', async (t) => {
    const { app, workers } = await setup(t, { workerRunMaxMs: 40 })
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' })
    await waitFor(() => app.facade.dispatch.get(dispatch.id)?.state, (state) => state === 'failed', 'budget')
    assert.match(app.facade.dispatch.get(dispatch.id)?.reason ?? '', /exceeded 40 ms/)
    // The record is settled first; the card patch goes through the room executor a beat later (I8 ordering, F-9).
    await waitFor(async () => (await workerCard(app, roomId, dispatch.id))?.card?.state, (state) => state === 'terminated', 'terminated card')
    // Design 009: the settlement tells the bot (its receipt turn) before the budget's own cancel of the worker, so the cancel is awaited here.
    await waitFor(() => workers.opened[0]?.cancels, (cancels) => cancels?.length === 1, 'the worker cancelled by the budget')
    assert.deepEqual(workers.opened[0]?.cancels, ['timeout'])
  })

  it('a human cancels a running dispatch from the browser command: failed with the reason, a terminated card, the worker cancelled once, a late status is a no-op; a second cancel is AlreadyReported', async (t) => {
    const { app, logs, workers } = await setup(t)
    const { botId, roomId } = await roomWithBot(app, 'Ada')
    const dispatch = await app.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' })
    const service = createApiService({ app, atSeq: () => 0, epoch: () => 'epoch-1' })
    assert.deepEqual(await service.dispatch({ commandId: 'cancel-dispatch-1', type: 'dispatch.cancel', dispatchId: dispatch.id, reason: 'took too long' }), { type: 'void' })
    const settled = app.facade.dispatch.get(dispatch.id)
    assert.equal(settled?.state, 'failed')
    assert.equal(settled?.reason, 'cancelled by the human: took too long')
    assert.deepEqual(workers.opened[0]?.cancels, ['cancelled by the human'], 'the worker session is cancelled exactly once, after the settlement')
    await waitFor(async () => (await workerCard(app, roomId, dispatch.id))?.card?.state, (state) => state === 'terminated', 'terminated card')
    assert.equal(logs.filter((entry) => entry.event === 'dispatch.settled').length, 1)
    // The worker ends without a report after the cancel (an adapter never reports a cancel); a late status is a no-op.
    workers.sink(0).onStatus({ kind: 'idle' })
    assert.equal(app.facade.dispatch.get(dispatch.id)?.state, 'failed')
    await assert.rejects(app.dispatch.cancel(dispatch.id), /AlreadyReported/u)
    await assert.rejects(service.dispatch({ commandId: 'cancel-dispatch-2', type: 'dispatch.cancel', dispatchId: 'disp_unknown', reason: 'x' }), /UnknownDispatch/u)
  })

  it('5.3 recover: running records without a live worker become unknown (F14); dispose cancels live workers and clears budgets', async (t) => {
    const storage = await createHarness()
    const workers = new FakeWorkers()
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const backend = new ScriptedBackend()
    const build = async (): Promise<BotRoomsApp> => {
      const app = createApp(await storage.open(), { backendFor: () => backend, openWorker: workers.openWorker, worktree: new FakeWorktree() }, { log: (event, data) => { logs.push({ event, data }) }, sleep: async () => {} })
      await app.recover()
      return app
    }
    t.after(async () => { await storage.cleanup() })
    const first = await build()
    const { botId, roomId } = await roomWithBot(first, 'Ada')
    const dispatch = await first.facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: 't' })
    await first.dispose()
    assert.deepEqual(workers.opened[0]?.cancels, ['plugin disposed'], 'dispose cancels the live worker')
    const second = await build()
    await waitFor(() => second.facade.dispatch.get(dispatch.id)?.state, (state) => state === 'unknown', 'unknown after restart')
    assert.match(second.facade.dispatch.get(dispatch.id)?.reason ?? '', /host restarted/)
    assert.equal((await workerCard(second, roomId, dispatch.id))?.card?.state, 'unknown')
    await second.dispose()
  })
})
