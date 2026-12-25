/**
 * Design 003 N6 / N7 through the real composition root: removing a room closes every member's
 * session of that room (and only those), a member leaving a room closes that (bot, room) session,
 * and the startup sweep drops the `backends` entries of rooms that are gone or the bot left.
 * Design 011 §4.4: the entry's worktree directory goes with it — on remove / removeMember /
 * clearHistory through the row closure (the row first, the directory after), for a deleted room's
 * entry and an orphan bot row before the sweep drops what names them, and for a worktree no row
 * knows (a crash between `prepare` and the id + path write) by listing the repository.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'
import { FakeWorktree } from '../dispatch/helpers.ts'

const mention = (name: string, text: string): string => `@${name} ${text}`

async function botInTwoRooms(h: AppHarness): Promise<{ readonly botId: string; readonly name: string; readonly roomA: string; readonly roomB: string }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name: 'Ada' })
  const roomA = await facade.rooms.create({ name: 'A', memberIds: [bot.id], replyMode: 'mentions' })
  const roomB = await facade.rooms.create({ name: 'B', memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, name: bot.name, roomA: roomA.id, roomB: roomB.id }
}

async function oneTurn(h: AppHarness, roomId: string, name: string): Promise<void> {
  h.backend.script = () => 'ok'
  await h.app().facade.rooms.post({ roomId, authorId: 'human', text: mention(name, 'hi'), commandId: commandId() })
  await waitFor(() => h.app().facade.turns.list(roomId).map((turn) => turn.state), (states) => states.length > 0 && states.every((state) => state === 'done'), 'the turn done')
}

describe('sessions follow the rooms (design 003)', () => {
  it('removing a room closes its members\' sessions of that room; the same bot\'s session in another room stays and is reused', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 2, 'a session per room')

      await h.app().facade.rooms.remove(roomA)

      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomA}`], 'room A\'s session was closed through the adapter')
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 2, 'room B\'s session survived: nothing was opened again')
      assert.equal(h.app().turns.hasPending(botId), false)
    } finally {
      await h.cleanup()
    }
  })

  it('a member leaving a room closes that (bot, room) session; coming back opens a fresh one', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await oneTurn(h, roomB, name)

      await h.app().facade.rooms.removeMember(roomB, botId)

      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomB}`])
      await h.app().facade.rooms.addMember(roomB, botId)
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 3, 'room B opened a new session for the returning member; room A\'s was never touched')
      assert.equal(h.backend.disposedRooms.length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('the startup sweep drops the session entries of rooms that are gone and of rooms the bot left; the other entries stay', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await h.app().storage.backends.replace(botId, {
        botId, kind: 'dsh-agent', workers: [],
        sessions: [{ roomId: roomA, sessionId: 'sess-a' }, { roomId: roomB, sessionId: 'sess-b' }, { roomId: 'room_gone', sessionId: 'sess-gone' }],
      })
      await h.app().facade.rooms.removeMember(roomB, botId)

      await h.restart()

      const stored = h.app().storage.backends.get(botId)
      assert.deepEqual(stored?.sessions, [{ roomId: roomA, sessionId: 'sess-a' }])
    } finally {
      await h.cleanup()
    }
  })
})

/* ------------------------------------------------------------------ design 011 §4.4: the worktree goes with the entry */

/** A harness whose sessions get worktrees: every room directory below is a repository root of its own. */
async function worktreeHarness(t: TestContext): Promise<{ readonly h: AppHarness; readonly worktree: FakeWorktree }> {
  const worktree = new FakeWorktree()
  const h = await createAppHarness({ sessionRow: true, worktree })
  h.backend.reportSessions = 'open'
  t.after(async () => { await h.cleanup() })
  return { h, worktree }
}

async function botInRepoRoom(h: AppHarness, worktree: FakeWorktree, name: string, dir: string): Promise<{ readonly botId: string; readonly name: string; readonly roomId: string }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name })
  const room = await facade.rooms.create({ name: `room-${name}`, memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: dir })
  worktree.repos.set(dir, dir)
  return { botId: bot.id, name: bot.name, roomId: room.id }
}

const entriesOf = (h: AppHarness, botId: string) => h.app().storage.backends.get(botId)?.sessions ?? []

describe('a replaced session loses its worktree (design 011 §4.4)', () => {
  it('remove / removeMember / clearHistory: the entry leaves the row and its directory goes after it — the branch stays (F3: the directory, not the branch)', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const { botId, name, roomId } = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    await oneTurn(h, roomId, name)
    const path = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(entriesOf(h, botId)[0]?.worktreePath, path)

    // clearHistory: the session is replaced — the directory and the entry go.
    await h.app().facade.rooms.clearHistory(roomId)
    assert.deepEqual(entriesOf(h, botId), [])
    assert.deepEqual(worktree.removals, [path])

    // A new session gets a new worktree; removeMember takes that one away the same way.
    await oneTurn(h, roomId, name)
    const second = `/room/a/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    assert.notEqual(second, path)
    await h.app().facade.rooms.removeMember(roomId, botId)
    assert.deepEqual(entriesOf(h, botId), [])
    assert.deepEqual(worktree.removals, [path, second])
    assert.equal(worktree.prepares.length, 2, 'the branches stay (nothing deletes a branch)')

    // Coming back: a third worktree; removing the room removes it too.
    await h.app().facade.rooms.addMember(roomId, botId)
    await oneTurn(h, roomId, name)
    const third = `/room/a/.agents/worktrees/${worktree.prepares[2]!.branch.replaceAll('/', '-')}`
    await h.app().facade.rooms.remove(roomId)
    assert.deepEqual(entriesOf(h, botId), [])
    assert.deepEqual(worktree.removals, [path, second, third])
  })

  it('the row write comes first (分歧五): a failed entry write removes nothing, the entry stays for the startup sweep', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const { botId, name, roomId } = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    await oneTurn(h, roomId, name)
    const path = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    const table = h.app().storage.backends
    const update = table.update
    table.update = (() => { throw new Error('disk gone') }) as typeof table.update
    await h.app().facade.rooms.remove(roomId)
    assert.deepEqual(worktree.removals, [], 'the directory stayed: the row still names it')
    assert.equal(entriesOf(h, botId)[0]?.worktreePath, path)
    table.update = update
    await h.restart()
    assert.deepEqual(entriesOf(h, botId), [], 'the sweep drops the entry of the vanished room')
    assert.deepEqual(worktree.removals, [path], 'and removes its directory first')
  })

  it('a bot rebound to another backend kind: the next session\'s id lands under the new kind, the OLD kind\'s adapter closes every room\'s session first, and every old entry\'s worktree goes (the new adapter is mid-open, so it is not asked)', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const ada = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    const roomB = await h.app().facade.rooms.create({ name: 'B', memberIds: [ada.botId], replyMode: 'mentions', defaultWorkingDir: '/room/b' })
    worktree.repos.set('/room/b', '/room/b')
    await oneTurn(h, ada.roomId, ada.name)
    const pathA = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(entriesOf(h, ada.botId)[0]?.worktreePath, pathA)
    assert.equal(h.app().storage.backends.get(ada.botId)?.kind, 'dsh-agent')

    // Rebind; the first session of the new kind is room B's (room A's old-kind session and entry are still there).
    await h.app().facade.bots.update(ada.botId, { agent: { kind: 'cli-acp', command: 'claude', args: [] } })
    await oneTurn(h, roomB.id, ada.name)

    assert.deepEqual(h.logs.filter((entry) => entry.event === 'backend.disposeRoomOfKind').map((entry) => entry.data), [{ kind: 'dsh-agent', botId: ada.botId, roomId: ada.roomId }], 'the old kind\'s adapter closed room A\'s session; the new one, mid-open, was not asked')
    assert.deepEqual(worktree.removals, [pathA], 'room A\'s worktree went before the new kind\'s entry was written')
    assert.equal(h.app().storage.backends.get(ada.botId)?.kind, 'cli-acp')
    assert.deepEqual(entriesOf(h, ada.botId).map((entry) => entry.roomId), [roomB.id], 'the old kind\'s entries are gone (a resumed id would be another kind\'s)')
    assert.equal(entriesOf(h, ada.botId)[0]?.worktreePath, `/room/b/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`, 'the new kind\'s session got its own worktree')
  })

  it('a bot rebound to another backend kind, then a restart: the next turn in the room that HAS the old entry opens the new kind in a worktree of its own — never in the old kind\'s, which is removed under it (L13: the row and the cwd agree)', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const ada = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    await oneTurn(h, ada.roomId, ada.name)
    const pathA = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(entriesOf(h, ada.botId)[0]?.worktreePath, pathA)

    // The row entry is the OLD kind\'s: the new kind must not read it as its session\'s worktree.
    await h.app().facade.bots.update(ada.botId, { agent: { kind: 'cli-acp', command: 'claude', args: [] } })
    await h.restart()
    h.backend.reportSessions = 'open'
    await oneTurn(h, ada.roomId, ada.name)

    assert.equal(worktree.prepares.length, 2, 'the new kind prepared a worktree of its own')
    const pathNew = `/room/a/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    assert.notEqual(pathNew, pathA)
    assert.equal(h.backend.openInputs.at(-1)!.cwd, pathNew, 'the new kind\'s session runs in its own worktree, not the old kind\'s')
    assert.deepEqual(h.logs.filter((entry) => entry.event === 'backend.disposeRoomOfKind').map((entry) => entry.data), [{ kind: 'dsh-agent', botId: ada.botId, roomId: ada.roomId }], 'the OLD kind\'s adapter closed the room first (M-27)')
    assert.deepEqual(worktree.removals, [pathA], 'then the old kind\'s directory went — and only it')
    assert.equal(h.app().storage.backends.get(ada.botId)?.kind, 'cli-acp')
    assert.deepEqual(entriesOf(h, ada.botId), [{ roomId: ada.roomId, sessionId: 'sess-2', worktreePath: pathNew }], 'the new entry names the worktree the new session runs in, written with its id')
  })

  it('a bot rebound to another backend kind with its old session still cached: the new kind opens its own session in a worktree of its own; the old kind\'s session and directory go when the new id lands', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const ada = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    await oneTurn(h, ada.roomId, ada.name)
    const pathA = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    const opensBefore = h.backend.opens.length

    await h.app().facade.bots.update(ada.botId, { agent: { kind: 'cli-acp', command: 'claude', args: [] } })
    await oneTurn(h, ada.roomId, ada.name)

    assert.equal(h.backend.opens.length, opensBefore + 1, 'the old kind\'s cached session is not handed to the new kind')
    const pathNew = `/room/a/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    assert.equal(h.backend.openInputs.at(-1)!.cwd, pathNew)
    assert.deepEqual(worktree.removals, [pathA])
    assert.deepEqual(entriesOf(h, ada.botId), [{ roomId: ada.roomId, sessionId: 'sess-2', worktreePath: pathNew }])
  })
})

describe('the startup sweep and worktrees (design 011 §4.4 ① ② ③)', () => {
  it('a deleted room\'s entry loses its directory before the entry; an orphan bot row\'s worktrees go before the row; a worktree no row knows goes by the repository list — a dispatch\'s never, one list per repository', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    const ada = await botInRepoRoom(h, worktree, 'Ada', '/room/a')
    const bob = await botInRepoRoom(h, worktree, 'Bob', '/room/b')
    await oneTurn(h, ada.roomId, ada.name)
    await oneTurn(h, bob.roomId, bob.name)
    const adaPath = `/room/a/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    const bobPath = `/room/b/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    // ① Ada's room is gone by hand (a removal that stopped before its row update) — the entry still names it.
    await h.app().storage.rooms.delete(ada.roomId)
    // ② A bot row nothing knows any more, with a worktree of its own.
    const orphanPath = '/room/gone/.agents/worktrees/bot-rooms-bot_gone000000-deadbeefcafe'
    await h.app().storage.backends.replace('bot_gone000000', { botId: 'bot_gone000000', kind: 'dsh-agent', workers: [], sessions: [{ roomId: 'room_gone', sessionId: 'sess-gone', worktreePath: orphanPath }] })
    // ③ What the repository of Bob's room lists: Bob's own (referenced), an orphan of a crash between prepare and the
    // id + path write, and a dispatch's (never touched).
    const orphanInB = `/room/b/.agents/worktrees/bot-rooms-${bob.botId}-0123456789ab`
    const dispatchDir = '/room/b/.agents/worktrees/bot-rooms-disp_1234567890ab'
    worktree.listed.set('/room/b', [bobPath, orphanInB, dispatchDir])
    worktree.removals.length = 0

    await h.restart()

    assert.deepEqual(worktree.removals, [adaPath, orphanPath, orphanInB], '① then ② then ③, each once')
    assert.deepEqual(entriesOf(h, ada.botId), [], 'the gone room\'s entry is gone')
    assert.equal(h.app().storage.backends.get('bot_gone000000'), undefined, 'the orphan bot row is gone')
    assert.equal(entriesOf(h, bob.botId)[0]?.worktreePath, bobPath, 'a referenced worktree stays')
    assert.deepEqual(worktree.lists, ['/room/b'], 'one list per repository; Ada\'s room is gone, so its root is not asked')
    assert.equal(worktree.lists.length, 1)
  })

  it('a directory deleted by hand: `remove` throws and the repository worktree list is pruned instead (L15); a directory that stays is a logged failure', async (t) => {
    const { h, worktree } = await worktreeHarness(t)
    // A real directory: the fake's `prepare` creates it, so "gone" and "still there" are facts of the file system.
    const repo = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-prune-'))
    t.after(() => { rmSync(repo, { recursive: true, force: true }) })
    worktree.root = ''
    const { botId, name, roomId } = await botInRepoRoom(h, worktree, 'Ada', repo)
    await oneTurn(h, roomId, name)
    const path = `${repo}/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(existsSync(path), true)
    rmSync(path, { recursive: true })
    worktree.failRemove = new Error(`fatal: '${path}' is not a working tree`)
    await h.app().facade.rooms.clearHistory(roomId)
    assert.deepEqual(entriesOf(h, botId), [], 'the entry went: the row is the truth')
    assert.deepEqual(worktree.prunes, [repo], 'the fallback for a directory that is already gone')
    assert.equal(h.logs.some((entry) => entry.event === 'session.worktreeRemoveFailed'), false, 'a gone directory is not a failure')
    // A directory that cannot be removed stays, and that is a logged failure — never a throw (the row was written).
    await oneTurn(h, roomId, name)
    const second = `${repo}/.agents/worktrees/${worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    worktree.failRemove = new Error('permission denied')
    await h.app().facade.rooms.clearHistory(roomId)
    assert.equal(existsSync(second), true)
    assert.equal(h.logs.some((entry) => entry.event === 'session.worktreeRemoveFailed' && entry.data.path === second), true)
  })
})
