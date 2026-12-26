/**
 * Design 002 S2 / S5 / S6 through the real composition root: `rooms.remove` (R1–R6) leaves nothing of
 * the room in the five tables and ends its turns and workers; the gate drops every later command of
 * the room except `turn-finished` (settle only, no post); `bots.remove` (B1–R4') drops the bot's rows
 * and keeps its home and its history; the startup sweep removes what a removal that stopped half way
 * left behind.
 */
import assert from 'node:assert/strict'
import { readdir, stat } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { mailKey } from '../../host/handoff/index.ts'
import type { DispatchRecord, MailRecord } from '../../host/storage/index.ts'
import { commandId, createAppHarness, ScriptedBackend, tick, waitFor, type AppHarness } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from '../dispatch/helpers.ts'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const code = (expected: string) => (error: unknown) => error instanceof BotRoomsError && error.code === expected

const mail = (id: string, roomId: string, fromBotId: string, toBotId: string): MailRecord =>
  ({ id, type: 'handoff', state: 'sent', roomId, fromBotId, toBotId, srcTurnOpId: `turn:${id}`, createdAt: 1 })

const dispatch = (id: string, roomId: string, botId: string): DispatchRecord =>
  ({ id, roomId, botId, repo: '/repos/alpha', task: 'task', branch: `bot-rooms/${id}`, worktreePath: `/repos/alpha/${id}`, baseCommit: '0123abcd', state: 'failed', worker: {}, startedAt: 1, settledAt: 2, reason: 'x' })

const tablesOf = (app: BotRoomsApp, roomId: string) => ({
  posts: app.storage.posts.all(roomId).length,
  turns: app.storage.turns.list().filter((record) => record.roomId === roomId).length,
  mails: app.storage.mails.list().filter((record) => record.roomId === roomId).length,
  items: app.storage.items.list().filter((record) => record.roomId === roomId).length,
  dispatches: app.storage.dispatches.list().filter((record) => record.roomId === roomId).length,
})

async function twoRooms(h: AppHarness): Promise<{ readonly alice: string; readonly bob: string; readonly roomA: string; readonly roomB: string }> {
  const { facade } = h.app()
  const alice = await facade.bots.create({ name: 'Alice' })
  const bob = await facade.bots.create({ name: 'Bob' })
  const roomA = await facade.rooms.create({ name: 'A', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
  const roomB = await facade.rooms.create({ name: 'B', memberIds: [bob.id], replyMode: 'mentions' })
  return { alice: alice.id, bob: bob.id, roomA: roomA.id, roomB: roomB.id }
}

describe('rooms.remove (design 002 S5 / S2)', () => {
  it('the five tables hold nothing of the room afterwards, the index forgets it, another room keeps everything; a second removal is RoomNotFound', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      h.backend.script = () => 'done'
      const { alice, bob, roomA, roomB } = await twoRooms(h)
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await facade.rooms.post({ roomId: roomB, authorId: 'human', text: '@Bob hi', commandId: commandId() })
      await waitFor(() => facade.turns.list(), (turns) => turns.length === 2 && turns.every((turn) => turn.state === 'done'), 'both replies')
      // An item owes its owner a wake (ADR-8): one more turn and reply per room.
      await facade.items.create({ roomId: roomA, ownerBotId: alice, title: 'task A', actor: { kind: 'human' } })
      await facade.items.create({ roomId: roomB, ownerBotId: bob, title: 'task B', actor: { kind: 'human' } })
      await waitFor(() => facade.turns.list(), (turns) => turns.length === 4 && turns.every((turn) => turn.state === 'done'), 'both wakes')
      await storage.mails.create(mailKey('mail_a'), mail('mail_a', roomA, alice, bob))
      await storage.mails.create(mailKey('mail_b'), mail('mail_b', roomB, bob, bob))
      await storage.dispatches.create('disp_a', dispatch('disp_a', roomA, alice))
      await storage.dispatches.create('disp_b', dispatch('disp_b', roomB, bob))
      const postA = (await facade.posts.page(roomA))[0]!
      const beforeA = tablesOf(app, roomA)
      const beforeB = tablesOf(app, roomB)
      assert.deepEqual(Object.values(beforeA).every((count) => count > 0), true, `every table holds something of the room: ${JSON.stringify(beforeA)}`)

      await facade.rooms.remove(roomA)

      assert.deepEqual(tablesOf(app, roomA), { posts: 0, turns: 0, mails: 0, items: 0, dispatches: 0 })
      assert.equal(storage.posts.roomIds().includes(roomA), false, 'no chunk key of the room is left')
      assert.equal(facade.rooms.get(roomA), undefined)
      assert.deepEqual(facade.rooms.summaries().map((room) => room.id), [roomB], 'the RoomIndex forgot it')
      assert.equal(facade.posts.get(postA.id), undefined, 'the postId index forgot it')
      assert.equal(storage.mails.get(mailKey('mail_b'))?.roomId, roomB)
      assert.equal(facade.items.get((storage.items.list()[0] as { id: string }).id)?.roomId, roomB)
      assert.equal(facade.dispatch.get('disp_b')?.roomId, roomB)
      assert.deepEqual(tablesOf(app, roomB), beforeB)
      assert.ok(h.logs.some((entry) => entry.event === 'room.removed' && entry.data.roomId === roomA))
      // The bot still works in the other room (its slot and FIFO were released by R3): its post turn, its wake turn, one more.
      await facade.rooms.post({ roomId: roomB, authorId: 'human', text: '@Bob again', commandId: commandId() })
      await waitFor(() => facade.turns.list(roomB), (turns) => turns.length === beforeB.turns + 1 && turns.every((turn) => turn.state === 'done'), 'Bob answers in B')
      await assert.rejects(facade.rooms.remove(roomA), code('RoomNotFound'))
    } finally {
      await h.cleanup()
    }
  })

  it('a delivered turn is aborted and a reserved one settled: hasPending is false, the slot and the reservation are free, the wait tables are empty, and the late turn-finished lands nothing', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, roomA } = await twoRooms(h)
      const reply = deferred<string>()
      // The turn in flight asks for a permission and a question first: both cards are open when the room goes.
      h.backend.script = async (botId) => {
        const sink = h.backend.sinks.get(botId)!
        assert.ok(sink.onQuestion !== undefined, 'turns gives every turn sink a question channel')
        void sink.onQuestion({ callId: 'call_q', turnOpId: '', toolName: 'AskUserQuestion', title: 'Sure?', questions: [{ prompt: 'Go?', options: ['Yes', 'No'] }] })
        void sink.onApproval({ callId: 'call_a', turnOpId: '', toolName: 'Bash', reason: 'ls' })
        return reply.promise
      }
      const first = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const cardPost = (await waitFor(async () => (await facade.posts.page(roomA)).find((post) => post.card?.type === 'approval'), (post) => post !== undefined, 'the approval card'))!
      await waitFor(async () => (await facade.posts.page(roomA)).filter((post) => post.card?.state === 'pending' || post.card?.state === 'open').length, (n) => n === 2, 'both cards')
      assert.equal(facade.approval.pending().length, 1)
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => app.turns.pendingCount(), (count) => count === 1, 'the second turn is reserved behind the slot (the delivered one stopped counting at markDelivered)')
      assert.equal(app.turns.hasPending(alice), true)
      assert.equal(facade.turns.list(roomA).length, 2)
      const heard: Array<[string, string]> = []
      facade.turns.subscribe((operationId, state) => { heard.push([operationId, state]) })
      // The room's executor is held on a card patch, so the aborted turn's `turn-finished` cannot do the
      // settling or clean the wait tables itself: everything below is `remove`'s own work.
      const hold = deferred<void>()
      let held = false
      const patchCard = storage.posts.patchCard.bind(storage.posts)
      storage.posts.patchCard = async (roomId, postId, patch) => {
        held = true
        await hold.promise
        return patchCard(roomId, postId, patch)
      }
      const heldCommand = facade.rooms.enqueue({ type: 'card-patch', roomId: roomA, postId: cardPost.id, patch: { state: 'cancelled' } }, 'system').catch(() => undefined)
      await waitFor(() => held, (isHeld) => isHeld, 'the executor is held')

      await facade.rooms.remove(roomA)

      assert.equal(h.backend.deliveries[0]!.signal.aborted, true, 'the delivered turn was aborted')
      // R3 settles through `turns.settle`: the board hears the terminal state (a purge alone would be silent).
      assert.ok(heard.some(([operationId, state]) => operationId === first.turns[0]!.operationId && state === 'cancelled'), `the delivered turn was settled cancelled: ${JSON.stringify(heard)}`)
      assert.deepEqual(facade.approval.pending(), [], 'the approval wait table holds nothing of the room')
      assert.equal(app.turns.hasPending(alice), false)
      assert.equal(app.turns.slotOf(alice, roomA), undefined)
      assert.equal(app.turns.pendingCount(), 0, 'the reserved turn gave its reservation back')
      assert.equal(facade.turns.list(roomA).length, 0)
      // Released: the queued turn-finished meets a purged record and lands nothing — no reply, no notice, no card.
      hold.resolve()
      reply.resolve('too late')
      await heldCommand
      await tick()
      await tick()
      assert.equal((await facade.posts.page(roomA)).length, 0)
      assert.equal(app.turns.hasPending(alice), false)
      assert.deepEqual(facade.approval.pending(), [])
      assert.equal(h.backend.deliveries.length, 1, 'the reserved turn never ran')
    } finally {
      await h.cleanup()
    }
  })

  it('a room removed while a command of it is still running never gets another post (appendSystem skips a room whose row is gone)', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, roomA } = await twoRooms(h)
      const room = facade.rooms.get(roomA)!
      await facade.rooms.setReplyMode(roomA, 'bot', alice)
      // The removal lands between the member update and the notice it would write (the race behind D2).
      const update = storage.rooms.update.bind(storage.rooms)
      storage.rooms.update = async (key, fn) => {
        const next = await update(key, fn)
        if (key === roomA) await storage.rooms.delete(roomA)
        return next
      }
      assert.equal(room.memberIds.length, 2)

      await facade.rooms.removeMember(roomA, alice)

      assert.equal(facade.rooms.get(roomA), undefined)
      assert.equal(storage.posts.all(roomA).length, 0, 'no 「回复模式改为仅回应 @」 notice for a room that is gone')
      assert.throws(() => facade.rooms.markRead(roomA), code('RoomNotFound'))
    } finally {
      await h.cleanup()
    }
  })

  it('a running worker of the room is cancelled through the cancel path; another room\'s worker keeps running', async (t) => {
    const storage = await createHarness()
    const worktree = new FakeWorktree()
    const workers = new FakeWorkers()
    const backend = new ScriptedBackend()
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const log: Log = (event, data) => { logs.push({ event, data }) }
    const opened = await storage.open()
    const app = createApp(opened, {
      backendFor: () => backend, openWorker: workers.openWorker, worktree,
      forgetBot: async (botId) => { await opened.backends.delete(botId) },
    }, { log, sleep: async () => {} })
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
    })
    await app.recover()
    const { facade } = app
    const ada = await facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })
    const roomA = await facade.rooms.create({ name: 'A', memberIds: [ada.id], replyMode: 'mentions' })
    const roomB = await facade.rooms.create({ name: 'B', memberIds: [ada.id], replyMode: 'mentions' })
    const a1 = await facade.dispatch.start(ada.id, { roomId: roomA.id, repo: '/repos/alpha', task: 'job a' })
    const b1 = await facade.dispatch.start(ada.id, { roomId: roomB.id, repo: '/repos/alpha', task: 'job b' })
    assert.equal(facade.dispatch.list().filter((entry) => entry.state === 'running').length, 2)

    await facade.rooms.remove(roomA.id)

    assert.equal(facade.dispatch.get(a1.id), undefined, 'the dispatch record went with the room')
    assert.equal(facade.dispatch.get(b1.id)?.state, 'running')
    assert.deepEqual(workers.opened[0]!.cancels, ['cancelled by the human'], 'the worker of the room was cancelled')
    assert.deepEqual(workers.opened[1]!.cancels, [])
    assert.equal(logs.some((entry) => entry.event === 'dispatch.purged' && entry.data.dispatchId === a1.id), true)
    // The card patch of the cancelled worker met the gate: the room has no post at all.
    assert.equal(opened.posts.roomIds().includes(roomA.id), false)
    // The pool slot is free again.
    const b2 = await facade.dispatch.start(ada.id, { roomId: roomB.id, repo: '/repos/alpha', task: 'job b2' })
    assert.equal(facade.dispatch.get(b2.id)?.state, 'running')
  })
})

describe('rooms.remove when R3–R5 fail (design 002 R6)', () => {
  it('a storage failure after the commit point rejects the command, yet the room index forgets the room (no ghost room in /state) and a retry answers RoomNotFound', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, roomA, roomB } = await twoRooms(h)
      const reply = deferred<string>()
      h.backend.script = () => reply.promise
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice hold', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'delivered')
      assert.ok(facade.rooms.summaries().some((room) => room.id === roomA))
      // Every turn write fails from here on (R3's settlement is the first one).
      const update = storage.turns.update
      storage.turns.update = (() => { throw new BotRoomsError('storageUnavailable', 'disk gone') }) as typeof storage.turns.update

      await assert.rejects(facade.rooms.remove(roomA), code('storageUnavailable'))

      storage.turns.update = update
      assert.equal(storage.rooms.get(roomA), undefined, 'the commit point held')
      assert.deepEqual(facade.rooms.summaries().map((room) => room.id), [roomB], 'the index dropped the room although R3 threw')
      assert.deepEqual(facade.rooms.list().map((room) => room.id), [roomB])
      await assert.rejects(facade.rooms.remove(roomA), code('RoomNotFound'))
      reply.resolve('late')
      await tick()
      assert.equal((await facade.posts.page(roomB)).some((post) => post.author.kind === 'system'), false, 'the other room saw nothing')
      assert.equal(alice.length > 0, true)
    } finally {
      await h.cleanup()
    }
  })
})

describe('the gate (design 002 S2, review B)', () => {
  it('after the room row is gone every system command answers undefined, a post is RoomNotFound, and turn-finished still settles its turn without writing', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, roomA, roomB } = await twoRooms(h)
      const reply = deferred<string>()
      h.backend.script = () => reply.promise
      const posted = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice hold', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'delivered')
      // A removal that stopped right after its commit point: the row is gone, the turn is still live.
      await storage.rooms.delete(roomA)
      assert.equal(app.turns.hasPending(alice), true)

      // The gate reads the row, so it holds without `remove` having cleaned any memory.
      assert.equal(await facade.rooms.enqueue({ type: 'system-post', roomId: roomA, text: 'late' }, 'system'), undefined)
      assert.equal(await facade.rooms.enqueue({ type: 'card-patch', roomId: roomA, postId: posted.post.id, patch: { state: 'cancelled' } }, 'system'), undefined)
      assert.equal(await facade.rooms.enqueue({ type: 'handoff-eval', roomId: roomA, turnOpId: posted.turns[0]!.operationId }, 'user'), undefined)
      await assert.rejects(facade.rooms.post({ roomId: roomA, authorId: 'human', text: 'late post', commandId: commandId() }), code('RoomNotFound'))
      assert.equal((await facade.posts.page(roomA)).length, 1, 'appendSystem skipped: no notice landed')

      // The exception: the finished turn is settled (slot free), its reply is not written.
      reply.resolve('the reply')
      await waitFor(() => app.turns.hasPending(alice), (pending) => !pending, 'the slot is free')
      assert.equal(facade.turns.get(posted.turns[0]!.operationId)?.state, 'done')
      assert.equal((await facade.posts.page(roomA)).length, 1, 'no reply post for a room that is gone (D2)')
      assert.equal(app.turns.pendingCount(), 0)

      // A room that still exists keeps the full path.
      h.backend.script = () => 'fine'
      await facade.rooms.post({ roomId: roomB, authorId: 'human', text: '@Bob hi', commandId: commandId() })
      await waitFor(() => facade.posts.page(roomB), (posts) => posts.length === 2, 'Bob replies in B')
      assert.equal(typeof await facade.rooms.enqueue({ type: 'system-post', roomId: roomB, text: 'notice' }, 'system'), 'string', 'a room that exists still gets its notice')
    } finally {
      await h.cleanup()
    }
  })
})

describe('bots.remove (design 002 S5)', () => {
  it('the record, the allowlist row, the session row and every live turn of the bot go; its home and its history posts stay (D5); another bot keeps its rows', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, bob, roomA } = await twoRooms(h)
      h.backend.script = (botId) => `reply of ${botId}`
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice remember me', commandId: commandId() })
      await waitFor(() => facade.posts.page(roomA), (posts) => posts.length === 2, 'Alice replies')
      await storage.allowlist.create(alice, { botId: alice, tools: ['Bash'] })
      await storage.allowlist.create(bob, { botId: bob, tools: ['Write'] })
      await storage.backends.replace(alice, { botId: alice, kind: 'dsh-agent', sessions: [], sessionId: 'sess-alice', workers: [] })
      await storage.backends.replace(bob, { botId: bob, kind: 'dsh-agent', sessions: [], sessionId: 'sess-bob', workers: [] })
      const homeDir = facade.bots.get(alice)!.homeDir
      await facade.rooms.removeMember(roomA, alice)

      await facade.bots.remove(alice)

      assert.equal(facade.bots.get(alice), undefined)
      assert.equal(storage.allowlist.get(alice), undefined)
      assert.equal(storage.backends.get(alice), undefined)
      assert.equal(storage.turns.list().some((record) => record.botId === alice && record.state !== 'done' && record.state !== 'failed' && record.state !== 'cancelled' && record.state !== 'unknown'), false, 'no live turn of the bot is left')
      assert.equal(storage.allowlist.get(bob)?.tools[0], 'Write')
      assert.equal(storage.backends.get(bob)?.sessionId, 'sess-bob')
      // D5: the history stays, the author name included.
      const replies = (await facade.posts.page(roomA)).filter((post) => post.author.kind === 'bot')
      assert.equal(replies.length, 1)
      assert.equal(replies[0]!.author.kind === 'bot' ? replies[0]!.author.name : undefined, 'Alice')
      assert.equal(replies[0]!.text, `reply of ${alice}`)
      // B5: the home directory stays — renamed aside as <id>.removed-<ms> since #33, its SOUL intact.
      const archived = (await readdir(dirname(homeDir))).filter((name) => name.startsWith(`${basename(homeDir)}.removed-`))
      assert.equal(archived.length, 1, 'exactly one archived home')
      assert.ok((await stat(join(dirname(homeDir), archived[0]!, 'SOUL.md'))).isFile())
      await assert.rejects(facade.bots.remove(alice), code('BotNotFound'))
      await assert.rejects(facade.bots.remove('bot_nobody'), code('BotNotFound'))
      // The room and the other bot are untouched.
      assert.deepEqual(facade.rooms.get(roomA)?.memberIds, [bob])
      assert.equal(app.turns.hasPending(bob), false)
    } finally {
      await h.cleanup()
    }
  })

  it('D-20: a live turn\'s late cancel notice after bots.remove keeps the bot\'s name, not its id', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const ada = await facade.bots.create({ name: 'Ada' })
      const room = await facade.rooms.create({ name: 'Room', memberIds: [ada.id], replyMode: 'mentions' })
      const gate = deferred<string>()
      h.backend.script = () => gate.promise
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Ada hi', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (count) => count === 1, 'Ada\'s turn delivered')
      // The fake adapter's session cancel does not end the delivery, so the turn is still `delivered` when its bot is removed.
      await facade.rooms.removeMember(room.id, ada.id)
      assert.equal(facade.turns.get(posted.turns[0]!.operationId)?.state, 'delivered', 'the turn is live at bot removal')

      await facade.bots.remove(ada.id)
      gate.resolve('late')
      await waitFor(
        async () => (await facade.posts.page(room.id)).filter((post) => post.author.kind === 'system').map((post) => post.text),
        (texts) => texts.some((text) => text.endsWith('的回合已取消（bot removed）')),
        'the late cancel notice lands',
      )

      const notice = (await facade.posts.page(room.id)).find((post) => post.author.kind === 'system' && post.text.endsWith('的回合已取消（bot removed）'))
      assert.equal(notice?.text, 'Ada 的回合已取消（bot removed）')
      assert.ok(h.logs.some((entry) => entry.event === 'room.botNameFallback' && entry.data.botId === ada.id && entry.data.roomId === room.id && entry.data.turnOpId === posted.turns[0]!.operationId), 'the fallback is logged')
    } finally {
      await h.cleanup()
    }
  })

  it('design 011 §4.4: every worktree the row names goes with the bot — the sessions the cap evicted included (not in the cache) — and before the row that names them', async () => {
    const worktree = new FakeWorktree()
    const h = await createAppHarness({ sessionRow: true, worktree, maxOpenSessions: 1 })
    h.backend.reportSessions = 'open'
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Ada' })
      const roomA = await facade.rooms.create({ name: 'A', memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: '/repo/a' })
      const roomB = await facade.rooms.create({ name: 'B', memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: '/repo/b' })
      worktree.repos.set('/repo/a', '/repo/a')
      worktree.repos.set('/repo/b', '/repo/b')
      h.backend.script = () => 'ok'
      const oneTurn = async (roomId: string) => {
        await facade.rooms.post({ roomId, authorId: 'human', text: '@Ada hi', commandId: commandId() })
        await waitFor(() => facade.turns.list(roomId).map((turn) => turn.state), (states) => states.length > 0 && states.every((state) => state === 'done'), 'done')
      }
      await oneTurn(roomA.id)
      await oneTurn(roomB.id)
      assert.ok(h.logs.some((entry) => entry.event === 'backend.sessionEvicted'), 'room A\'s session was evicted for B')
      const [pathA, pathB] = worktree.prepares.map((prepared) => `${prepared.repo}/.agents/worktrees/${prepared.branch.replaceAll('/', '-')}`)
      assert.deepEqual(h.app().storage.backends.get(bot.id)?.sessions.map((entry) => entry.worktreePath), [pathA, pathB])
      assert.deepEqual(worktree.removals, [])
      // Room A goes while its row write fails (after the commit point, R6): the entry stays, so its directory does — the
      // evicted session is in no cache; only the row still knows the directory. Room B leaves normally.
      const table = h.app().storage.backends
      const update = table.update
      table.update = (() => { throw new Error('disk gone') }) as typeof table.update
      await facade.rooms.remove(roomA.id)
      table.update = update
      assert.deepEqual(worktree.removals, [], 'A\'s directory stayed: its entry does')
      assert.deepEqual(h.app().storage.backends.get(bot.id)?.sessions.map((entry) => entry.worktreePath), [pathA, pathB], 'both entries are still there')
      await facade.rooms.removeMember(roomB.id, bot.id)
      assert.deepEqual(worktree.removals, [pathB], 'B\'s directory went with its entry')
      assert.deepEqual(h.app().storage.backends.get(bot.id)?.sessions.map((entry) => entry.worktreePath), [pathA], 'A\'s entry is what the bot\'s removal still has')

      await facade.bots.remove(bot.id)

      assert.deepEqual(worktree.removals, [pathB, pathA], 'the evicted session\'s directory went by ROW, before the row did')
      assert.equal(h.app().storage.backends.get(bot.id), undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('BotInRoom still refuses and its message names the rooms; nothing is deleted then', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      await facade.rooms.create({ name: 'Alpha', memberIds: [alice.id], replyMode: 'mentions' })
      await facade.rooms.create({ name: 'Beta', memberIds: [alice.id], replyMode: 'mentions' })
      await storage.allowlist.create(alice.id, { botId: alice.id, tools: ['Bash'] })

      await assert.rejects(facade.bots.remove(alice.id), (error: unknown) =>
        error instanceof BotRoomsError && error.code === 'BotInRoom' && error.message.includes('Alpha') && error.message.includes('Beta'))

      assert.equal(facade.bots.get(alice.id)?.name, 'Alice')
      assert.equal(storage.allowlist.get(alice.id)?.tools[0], 'Bash')
    } finally {
      await h.cleanup()
    }
  })

  it('a membership write that races bots.remove never leaves the deleted bot in memberIds (addMember / room.create, either order)', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      const bob = await facade.bots.create({ name: 'Bob' })
      const home = await facade.rooms.create({ name: 'Home', memberIds: [bob.id], replyMode: 'mentions' })
      const outcome = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error as { code?: string | undefined }).code ?? 'unknown')
      let round = 0
      for (const first of ['membership', 'removal'] as const) {
        for (const path of ['addMember', 'create'] as const) {
          round += 1
          const bot = (await facade.bots.create({ name: `Racer-${String(round)}` })).id
          const target = await facade.rooms.create({ name: `Target-${String(round)}`, memberIds: [bob.id], replyMode: 'mentions' })
          // Both commands start in the same tick, each reading before the other has written.
          const membership = (): Promise<unknown> => path === 'addMember'
            ? facade.rooms.addMember(target.id, bot)
            : facade.rooms.create({ name: `Fresh-${String(round)}`, memberIds: [bot], replyMode: 'mentions' })
          const removal = (): Promise<unknown> => facade.bots.remove(bot)
          let joined: string
          let removed: string
          if (first === 'membership') {
            [joined, removed] = await Promise.all([outcome(membership()), outcome(removal())])
          } else {
            [removed, joined] = await Promise.all([outcome(removal()), outcome(membership())])
          }
          const ghost = storage.rooms.list().filter((room) => room.memberIds.includes(bot)).length
          if (removed === 'ok') {
            assert.equal(facade.bots.get(bot), undefined, `${first}/${path}: the bot is gone`)
            assert.equal(ghost, 0, `${first}/${path}: no room keeps a deleted bot as a member`)
            assert.ok(joined === 'BotNotFound' || joined === 'ok', `${first}/${path}: the membership write was refused or rolled back (${joined})`)
          } else {
            // Either the membership landed first (then the bot is still a member somewhere)…
            assert.equal(removed, 'BotInRoom', `${first}/${path}: the removal refused`)
            assert.equal(facade.bots.get(bot)?.id, bot, `${first}/${path}: a refused removal deletes nothing`)
            // …or the room was created in between and rolled back again (the removal saw it and refused).
            assert.equal(ghost, joined === 'ok' ? 1 : 0, `${first}/${path}: (${joined})`)
            assert.ok(joined === 'ok' || joined === 'BotNotFound', `${first}/${path}: the membership write landed or was rolled back (${joined})`)
          }
        }
      }
      assert.equal(home.memberIds.length, 1, 'the untouched room is unchanged')
      // The same read-inside-the-write for a repeat: two addMember of one bot in one tick land one member.
      const twin = (await facade.bots.create({ name: 'Twin' })).id
      const twice = await Promise.all([outcome(facade.rooms.addMember(home.id, twin)), outcome(facade.rooms.addMember(home.id, twin))])
      assert.deepEqual([...twice].sort(), ['invalidRequest', 'ok'])
      assert.equal(storage.rooms.get(home.id)?.memberIds.filter((id) => id === twin).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('a delivered turn of a bot that already left its room is aborted: the room gets one 已取消 notice, no reply, the slot is free', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade } = app
      const { alice, roomA } = await twoRooms(h)
      const reply = deferred<string>()
      h.backend.script = () => reply.promise
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice hold', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'delivered')
      await facade.rooms.removeMember(roomA, alice)

      await facade.bots.remove(alice)

      assert.equal(h.backend.deliveries[0]!.signal.aborted, true)
      assert.equal(app.turns.hasPending(alice), false)
      assert.equal(app.turns.slotOf(alice, roomA), undefined)
      assert.equal(app.turns.pendingCount(), 0)
      await waitFor(async () => (await facade.posts.page(roomA)).filter((post) => post.kind === 'system'), (notices) => notices.length === 1, 'one cancellation notice')
      await tick()
      const posts = await facade.posts.page(roomA)
      assert.equal(posts.filter((post) => post.kind === 'system').length, 1)
      assert.match(posts.at(-1)!.text, /已取消/u)
      assert.equal(posts.filter((post) => post.author.kind === 'bot').length, 0, 'no reply landed')
      // The turn record stays as history, terminal.
      assert.equal(facade.turns.list(roomA).length, 1)
      assert.notEqual(facade.turns.list(roomA)[0]!.state, 'delivered')
    } finally {
      await h.cleanup()
    }
  })
})

describe('startup orphan sweep (design 002 S6)', () => {
  it('records that name a deleted room or bot are swept by recover(); records of live rooms and bots are not touched; each class logs its count', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { alice, bob, roomA, roomB } = await twoRooms(h)
      h.backend.script = () => 'done'
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await facade.rooms.post({ roomId: roomB, authorId: 'human', text: '@Bob hi', commandId: commandId() })
      await waitFor(() => facade.turns.list(), (turns) => turns.length === 2 && turns.every((turn) => turn.state === 'done'), 'both replies')
      await facade.items.create({ roomId: roomA, ownerBotId: alice, title: 'task A', actor: { kind: 'human' } })
      await facade.items.create({ roomId: roomB, ownerBotId: bob, title: 'task B', actor: { kind: 'human' } })
      await waitFor(() => facade.turns.list(), (turns) => turns.length === 4 && turns.every((turn) => turn.state === 'done'), 'both wakes')
      await storage.mails.create(mailKey('mail_a'), mail('mail_a', roomA, alice, bob))
      await storage.mails.create(mailKey('mail_b'), mail('mail_b', roomB, bob, bob))
      await storage.dispatches.create('disp_a', dispatch('disp_a', roomA, alice))
      await storage.dispatches.create('disp_b', dispatch('disp_b', roomB, bob))
      await storage.allowlist.create(alice, { botId: alice, tools: ['Bash'] })
      await storage.allowlist.create(bob, { botId: bob, tools: ['Write'] })
      await storage.backends.replace(alice, { botId: alice, kind: 'dsh-agent', sessions: [], sessionId: 'sess-alice', workers: [] })
      await storage.backends.replace(bob, { botId: bob, kind: 'dsh-agent', sessions: [], sessionId: 'sess-bob', workers: [] })
      // A removal that stopped right after its commit points, plus a late session row of a bot that never existed.
      await storage.rooms.delete(roomA)
      await storage.bots.delete(alice)
      await storage.backends.replace('bot_never', { botId: 'bot_never', kind: 'dsh-agent', sessions: [], workers: [] })
      await storage.allowlist.create('bot_never', { botId: 'bot_never', tools: [] })
      const beforeB = tablesOf(app, roomB)

      await h.restart()

      const swept = h.app()
      assert.deepEqual(tablesOf(swept, roomA), { posts: 0, turns: 0, mails: 0, items: 0, dispatches: 0 })
      assert.deepEqual(tablesOf(swept, roomB), beforeB)
      assert.equal(swept.storage.allowlist.get(alice), undefined)
      assert.equal(swept.storage.backends.get(alice), undefined)
      assert.equal(swept.storage.backends.get('bot_never'), undefined)
      assert.equal(swept.storage.allowlist.get('bot_never'), undefined)
      assert.equal(swept.storage.allowlist.get(bob)?.tools[0], 'Write')
      assert.equal(swept.storage.backends.get(bob)?.sessionId, 'sess-bob')
      for (const table of ['turns', 'mails', 'items', 'dispatches', 'posts', 'backends', 'allowlist']) {
        assert.ok(h.logs.some((entry) => entry.event === 'app.orphansPurged' && entry.data.table === table), `purge of ${table} is logged`)
      }
      assert.ok(h.logs.some((entry) => entry.event === 'app.recovered'), 'the rest of the recovery still ran')
      assert.deepEqual(swept.facade.rooms.summaries().map((room) => room.id), [roomB])
      assert.equal(swept.turns.hasPending(bob), false)
    } finally {
      await h.cleanup()
    }
  })

  it('the sweep judges every record against the tables as they are then: a room created while an earlier class is still being deleted keeps its records', async (t) => {
    const storage = await createHarness()
    const backend = new ScriptedBackend()
    const opened = await storage.open()
    const app = createApp(opened, { backendFor: () => backend, openWorker: undefined, worktree: undefined }, { sleep: async () => {} })
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
    })
    await app.recover()
    const bob = await app.facade.bots.create({ name: 'Bob' })
    // An orphan of a room that never existed, so the sweep has something to delete before the item class.
    await opened.mails.create(mailKey('mail_orphan'), mail('mail_orphan', 'room_ghost', bob.id, bob.id))
    const purge = app.items.purgeOrphans
    let late: { readonly roomId: string; readonly itemId: string } | undefined
    app.items.purgeOrphans = async (kept) => {
      // A command that lands while the mail class is still being deleted: a new room with an item in it.
      const room = await app.facade.rooms.create({ name: 'Late', memberIds: [bob.id], replyMode: 'mentions' })
      const item = await app.facade.items.create({ roomId: room.id, ownerBotId: bob.id, title: 'late', actor: { kind: 'human' } })
      late = { roomId: room.id, itemId: item.id }
      return purge(kept)
    }

    await app.recover()

    assert.ok(late !== undefined, 'the room was created during the sweep')
    const created = late
    assert.equal(opened.mails.get(mailKey('mail_orphan')), undefined, 'the orphan went')
    assert.ok(opened.items.get(created.itemId) !== undefined, 'the item of the room created during the sweep stayed')
    assert.equal(opened.items.list().filter((record) => record.roomId === created.roomId).length, 1)
    assert.deepEqual(app.facade.rooms.summaries().map((room) => room.id), [created.roomId])
  })

  it('a turn of a bot whose removal stopped after the commit point is settled cancelled at startup: nothing is replayed, no post lands', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const alice = (await facade.bots.create({ name: 'Alice' })).id
      const roomA = (await facade.rooms.create({ name: 'A', memberIds: [alice], replyMode: 'mentions' })).id
      const reply = deferred<string>()
      h.backend.script = () => reply.promise
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice one', commandId: commandId() })
      await facade.rooms.post({ roomId: roomA, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the first turn delivered, the second reserved')
      const states = facade.turns.list(roomA).map((turn) => turn.state)
      assert.deepEqual([...states].sort(), ['delivered', 'reserved'])
      // B2 landed, then the process died before B3.
      await storage.bots.delete(alice)
      const postsBefore = (await facade.posts.page(roomA)).length
      const deliveriesBefore = h.backend.deliveries.length

      await h.restart()

      const swept = h.app()
      assert.deepEqual(swept.turns.list(roomA).map((turn) => swept.turns.recordOf(turn.operationId)).map((record) => [record?.state, record?.error]).sort(), [['cancelled', 'bot removed'], ['cancelled', 'bot removed']])
      assert.equal(swept.turns.pendingCount(), 0)
      assert.equal(swept.turns.hasPending(alice), false)
      assert.equal((await swept.facade.posts.page(roomA)).length, postsBefore, 'no replay notice, no failure post')
      assert.equal(h.backend.deliveries.length, deliveriesBefore, 'nothing was delivered for the deleted bot')
      assert.ok(h.logs.some((entry) => entry.event === 'app.orphansPurged' && entry.data.table === 'orphan-bot turns' && entry.data.purged === 2), 'the class logs its count')
    } finally {
      await h.cleanup()
    }
  })

  it('a sweep step that fails is logged and the startup still completes', async (t) => {
    const storage = await createHarness()
    const backend = new ScriptedBackend()
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const log: Log = (event, data) => { logs.push({ event, data }) }
    const opened = await storage.open()
    const app = createApp(opened, {
      backendFor: () => backend, openWorker: undefined, worktree: undefined,
      forgetBot: async () => { throw new Error('registry down') },
    }, { log, sleep: async () => {} })
    t.after(async () => {
      await app.dispose()
      await storage.cleanup()
    })
    await app.recover()
    const bob = await app.facade.bots.create({ name: 'Bob' })
    await opened.backends.replace('bot_gone', { botId: 'bot_gone', kind: 'dsh-agent', sessions: [], workers: [] })
    await opened.allowlist.create('bot_gone', { botId: 'bot_gone', tools: ['Bash'] })
    await opened.allowlist.create(bob.id, { botId: bob.id, tools: ['Write'] })
    const before = logs.length

    await app.recover()

    assert.ok(logs.slice(before).some((entry) => entry.event === 'app.orphanPurgeFailed' && entry.data.table === 'backends'), 'the failing class is logged')
    assert.equal(opened.backends.get('bot_gone') !== undefined, true, 'the row the failing step owned is left for the next start')
    assert.equal(opened.allowlist.get('bot_gone'), undefined, 'the class after the failing one still ran')
    assert.equal(opened.allowlist.get(bob.id)?.tools[0], 'Write')
    assert.ok(logs.slice(before).some((entry) => entry.event === 'app.recovered'), 'the recover chain was not cut')
    assert.equal(app.facade.bots.get(bob.id)?.name, 'Bob')
  })
})

describe('posts.removeRoom (design 002 S5)', () => {
  it('returns the number of chunk records deleted; 0 for a room without posts and for an unknown room', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'A', memberIds: [alice.id], replyMode: 'mentions' })
      assert.equal(await facade.posts.removeRoom(room.id), 0)
      assert.equal(await facade.posts.removeRoom('room_nobody'), 0)
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: 'nothing to see', commandId: commandId() })
      const first = (await facade.posts.page(room.id))[0]!
      assert.equal(await facade.posts.removeRoom(room.id), 1)
      assert.equal(await facade.posts.removeRoom(room.id), 0, 'a second call finds nothing')
      assert.equal(facade.posts.get(first.id), undefined)
      assert.equal((await facade.posts.page(room.id)).length, 0)
    } finally {
      await h.cleanup()
    }
  })
})
