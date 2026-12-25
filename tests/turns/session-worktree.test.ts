/**
 * Design 011 S4 (§4.3, §4.6, L12 / L13 / L17 / L25 / L26, N7 / N8 / N13): one worktree per session through the real
 * composition root — created before the first open, its row entry written with the session id in one update, the
 * sub-path variant, legacy sessions, the fallbacks when the prepare / the open / the id + path write fails, the restart
 * and the session cap keeping id and directory. The scripted backend reports ids like the real adapters
 * (`reportSessions`); the worktree is `tests/dispatch/helpers.ts` `FakeWorktree` with a repository map.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { BotRoomsApp } from '../../host/app/index.ts'
import { BackendOpenError } from '../../host/ports.ts'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'
import { FakeWorktree } from '../dispatch/helpers.ts'

interface Built {
  readonly h: AppHarness
  readonly worktree: FakeWorktree
  /** The current app (`h.restart()` builds a new one). */
  readonly app: () => BotRoomsApp
  readonly botId: string
  readonly roomId: string
}

async function setup(t: TestContext, options: { readonly roomDir?: string; readonly report?: 'open' | 'deliver'; readonly maxOpenSessions?: number } = {}): Promise<Built> {
  const worktree = new FakeWorktree()
  const h = await createAppHarness({ sessionRow: true, worktree, ...(options.maxOpenSessions === undefined ? {} : { maxOpenSessions: options.maxOpenSessions }) })
  h.backend.reportSessions = options.report ?? 'open'
  t.after(async () => { await h.cleanup() })
  const { facade } = h.app()
  const bot = await facade.bots.create({ name: 'Ada' })
  const roomDir = options.roomDir ?? '/room'
  const room = await facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: roomDir })
  worktree.repos.set(roomDir, '/room')
  return { h, worktree, app: () => h.app(), botId: bot.id, roomId: room.id }
}

const post = (b: Built, text = 'hi'): Promise<string> => b.app().facade.rooms.post({ roomId: b.roomId, authorId: 'human', text: `@Ada ${text}`, commandId: commandId() }).then((posted) => posted.turns[0]!.operationId)
const statesOf = (b: Built) => b.app().facade.turns.list(b.roomId).map((turn) => turn.state)
const settled = (b: Built) => waitFor(() => statesOf(b), (states) => states.length > 0 && states.every((state) => state !== 'reserved' && state !== 'delivered'), 'the turns to settle')
const entryOf = (b: Built) => b.app().storage.backends.get(b.botId)?.sessions.find((entry) => entry.roomId === b.roomId)
const logsOf = (b: Built, event: string) => b.h.logs.filter((entry) => entry.event === event)

describe('a session\'s worktree (design 011 §4.3)', () => {
  it('a room directory inside a repository: the worktree is prepared before the open, the session is born in it, and the row entry { roomId, sessionId, worktreePath } lands once, with the id, after it', async (t) => {
    const b = await setup(t)
    let beforeOpen: unknown
    // What the row and the prepared table look like when the adapter is asked for the session: no entry yet, the directory known to turns only.
    b.h.backend.openHook = () => {
      beforeOpen = { row: b.app().storage.backends.get(b.botId), prepared: b.app().facade.turns.preparedWorktreeOf(b.botId, b.roomId) }
    }
    const operationId = await post(b)
    await waitFor(() => b.app().facade.turns.get(operationId)?.state, (state) => state === 'done', 'the turn done')

    assert.equal(b.worktree.prepares.length, 1)
    assert.equal(b.worktree.prepares[0]!.repo, '/room', 'the worktree is created from the repository root')
    assert.match(b.worktree.prepares[0]!.branch, /^bot-rooms\/bot_[0-9a-f]{12}-[0-9a-f]{12}$/u, 'the branch is bot-rooms/<botId>-<12 hex>')
    const path = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.deepEqual(beforeOpen, { row: undefined, prepared: path }, 'before the open: no row entry, the prepared table knows the directory')
    assert.equal(b.h.backend.openInputs[0]!.cwd, path, 'the session runs in the worktree')
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-1', worktreePath: path }, 'the id and the path are one entry')
    assert.equal(b.app().facade.turns.preparedWorktreeOf(b.botId, b.roomId), undefined, 'the window closed')
    assert.equal(logsOf(b, 'session.worktreeRecorded').length, 1)

    // The next turn reuses the session: nothing is prepared or opened again.
    await post(b, 'again')
    await waitFor(() => statesOf(b), (states) => states.length === 2 && states.every((state) => state === 'done'), 'the second turn done')
    assert.equal(b.h.backend.opens.length, 1)
    assert.equal(b.worktree.prepares.length, 1)
    assert.deepEqual(b.worktree.removals, [], 'nothing is removed while the session lives')
  })

  it('a legacy entry (no worktreePath) keeps the room directory: no prepare, no git call (N8 / F5)', async (t) => {
    const b = await setup(t)
    await b.app().storage.backends.replace(b.botId, { botId: b.botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId: b.roomId, sessionId: 'sess-old' }] })
    await post(b)
    await settled(b)
    assert.equal(b.h.backend.openInputs[0]!.cwd, '/room')
    assert.equal(b.worktree.prepares.length, 0)
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-old' }, 'a resumed id is not reported again, the entry is untouched')
  })

  it('a directory outside any repository: the room directory, one session.worktreeUnavailable per directory, an entry without a path (L12)', async (t) => {
    const b = await setup(t)
    b.worktree.repos.clear()
    await post(b)
    await settled(b)
    await b.app().facade.rooms.clearHistory(b.roomId)
    await post(b, 'a new session')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'the replaced session opened')
    await settled(b)
    assert.deepEqual(b.h.backend.openInputs.map((input) => input.cwd), ['/room', '/room'])
    assert.equal(logsOf(b, 'session.worktreeUnavailable').length, 1, 'logged once per directory')
    assert.equal(entryOf(b)?.worktreePath, undefined)
  })

  it('prepare fails (a repository never committed): the room directory, one log with the reason, an entry without a path; the session is a legacy one from then on (L12)', async (t) => {
    const b = await setup(t)
    b.worktree.failPrepare = new Error('fatal: not a valid object name: HEAD')
    await post(b)
    await settled(b)
    assert.equal(b.h.backend.openInputs[0]!.cwd, '/room')
    const logged = logsOf(b, 'session.worktreeUnavailable')
    assert.equal(logged.length, 1)
    assert.match(String(logged[0]!.data.reason), /HEAD/u)
    assert.equal(entryOf(b)?.worktreePath, undefined)
    // Even once git would work: the entry has no path, so the session never moves — a replacement is a legacy one too (only the
    // next replacement after THAT would prepare again, which is the "unavailable" mark's job to prevent).
    b.worktree.failPrepare = undefined
    await b.app().facade.rooms.clearHistory(b.roomId)
    await post(b, 'again')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'the replaced session opened')
    await settled(b)
    assert.equal(b.worktree.prepares.length, 0, 'no second attempt for this directory')
    assert.equal(b.h.backend.openInputs[1]!.cwd, '/room')
    assert.equal(logsOf(b, 'session.worktreeUnavailable').length, 1)
  })

  it('the first open fails with no session: the worktree is removed at once, no entry is written, and the retry prepares a new one — a new short id, a new branch (L25)', async (t) => {
    const b = await setup(t)
    b.h.backend.openError = new BackendOpenError('spawn', false, 'claude not found')
    const operationId = await post(b)
    await settled(b)
    assert.equal(b.app().facade.turns.get(operationId)?.state, 'failed')
    assert.equal(b.worktree.prepares.length, 1)
    const first = b.worktree.prepares[0]!.branch
    assert.deepEqual(b.worktree.removals, [`/room/.agents/worktrees/${first.replaceAll('/', '-')}`], 'the directory went back')
    assert.equal(entryOf(b), undefined, 'no entry without a session')
    assert.equal(b.app().facade.turns.preparedWorktreeOf(b.botId, b.roomId), undefined)
    assert.equal(logsOf(b, 'session.worktreeDiscarded').length, 1)

    b.h.backend.openError = undefined
    await b.app().facade.turns.retry(operationId)
    await waitFor(() => b.app().facade.turns.get(operationId)?.state, (state) => state === 'done', 'the retried turn done')
    assert.equal(b.worktree.prepares.length, 2)
    assert.notEqual(b.worktree.prepares[1]!.branch, first, 'a new short id, a new branch')
    assert.equal(b.h.backend.openInputs.at(-1)!.cwd, `/room/.agents/worktrees/${b.worktree.prepares[1]!.branch.replaceAll('/', '-')}`)
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-1', worktreePath: b.h.backend.openInputs.at(-1)!.cwd })
  })

  it('a history clear while the worktree is being made: the late directory goes back and the turn, still reserved, is opened once more on a fresh worktree under the new generation (never wedged)', async (t) => {
    const b = await setup(t)
    let release: () => void = () => undefined
    b.worktree.hold = new Promise<void>((resolve) => { release = resolve })
    // C2 with nothing live; the turn below is reserved after it, so no cancel will ever settle it (design 004 Y-4).
    await b.app().turns.cancelRoom(b.roomId, 'history cleared')
    const operationId = await post(b)
    await waitFor(() => b.worktree.prepares.length, (n) => n === 1, 'the prepare started')
    assert.equal(b.h.backend.opens.length, 0, 'no open before the directory exists')
    // C3 of the history clear while the prepare is in flight.
    await b.app().turns.forgetRoom(b.roomId)
    release()
    await waitFor(() => b.app().facade.turns.get(operationId)?.state, (state) => state === 'done', 'the turn is delivered')
    assert.equal(b.worktree.prepares.length, 2, 'the late directory was replaced by a fresh one')
    assert.equal(b.worktree.removals.length, 1, 'the late one went back')
    assert.equal(b.h.backend.openInputs.length, 1, 'exactly one session was opened')
    assert.equal(logsOf(b, 'session.worktreeDiscarded')[0]?.data.reason, 'session forgotten')
    assert.equal(entryOf(b)?.worktreePath, b.h.backend.openInputs[0]!.cwd)
  })

  it('the bot leaves the room while the worktree is being made: the directory goes back and nothing opens', async (t) => {
    const b = await setup(t)
    let release: () => void = () => undefined
    b.worktree.hold = new Promise<void>((resolve) => { release = resolve })
    await post(b)
    await waitFor(() => b.worktree.prepares.length, (n) => n === 1, 'the prepare started')
    await b.app().facade.rooms.removeMember(b.roomId, b.botId)
    release()
    await waitFor(() => b.worktree.removals.length, (n) => n === 1, 'the directory went back')
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(b.h.backend.opens.length, 0, 'no session for a bot that left')
    assert.equal(logsOf(b, 'session.worktreeDiscarded')[0]?.data.reason, 'bot left the room')
    assert.equal(b.app().facade.turns.preparedWorktreeOf(b.botId, b.roomId), undefined)
  })

  it('L13 (dsh-agent / cli-acp shape: the id lands inside the open): the id + path write fails — the session is closed, the worktree removed, the open redone once on the room directory, the turn delivered with one attempt, the entry without a path', async (t) => {
    const b = await setup(t)
    // The row write fails for the first write and its one bounded retry, then works (the fallback's write lands).
    const table = b.app().storage.backends
    const real = table.update.bind(table)
    let failures = 2
    table.update = (async (...args: Parameters<typeof table.update>) => {
      if (failures > 0) {
        failures -= 1
        throw new BotRoomsError('storageUnavailable', 'disk gone')
      }
      return real(...args)
    }) as typeof table.update
    const operationId = await post(b)
    await waitFor(() => b.app().facade.turns.get(operationId)?.state, (state) => state === 'done', 'the turn is delivered')
    assert.equal(b.h.app().turns.recordOf(operationId)?.attempts, 1, 'the fallback is not an attempt')
    assert.equal(b.worktree.prepares.length, 1)
    const path = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.deepEqual(b.h.backend.openInputs.map((input) => input.cwd), [path, '/room'], 'the second open is the room directory\'s')
    assert.deepEqual(b.worktree.removals, [path], 'the directory went back')
    assert.ok(b.h.backend.cancels.includes('session record failed'), 'the session made in the worktree was closed by the adapter (L13)')
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-2' }, 'the entry has no path: a legacy session from now on')
    assert.equal(logsOf(b, 'session.worktreeRecordFailed').length, 1)
    assert.equal(logsOf(b, 'session.worktreeFallback').length, 1)
    assert.equal(failures, 0, 'the one write and its one retry were the failures')
    table.update = real
    // The session stays on the room directory until it is replaced (no third prepare).
    await post(b, 'again')
    await waitFor(() => statesOf(b), (states) => states.length === 2 && states.every((state) => state === 'done'), 'the second turn done')
    assert.equal(b.worktree.prepares.length, 1)
    assert.equal(b.h.backend.opens.length, 2)
  })

  it('L13 (stream-json shape: the id lands inside the first delivery, after markDelivered): the write fails — the delivery fails retryably, the worktree removed, the session closed; the retry opens in the room directory', async (t) => {
    const b = await setup(t, { report: 'deliver' })
    const table = b.app().storage.backends
    const real = table.update.bind(table)
    let failures = 2
    table.update = (async (...args: Parameters<typeof table.update>) => {
      if (failures > 0) {
        failures -= 1
        throw new BotRoomsError('storageUnavailable', 'disk gone')
      }
      return real(...args)
    }) as typeof table.update
    const operationId = await post(b)
    await settled(b)
    assert.equal(b.app().facade.turns.get(operationId)?.state, 'failed')
    assert.match(String(b.h.app().turns.recordOf(operationId)?.error), /could not be recorded/u)
    assert.equal(b.h.app().turns.recordOf(operationId)?.attempts, 1, 'this attempt is the one that counts')
    const path = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.deepEqual(b.worktree.removals, [path])
    assert.ok(b.h.backend.disposedRooms.includes(`${b.botId}\u0000${b.roomId}`), 'the session of the gone directory is closed through the adapter')
    assert.equal(entryOf(b), undefined, 'no entry was written')
    table.update = real
    await b.app().facade.turns.retry(operationId)
    await waitFor(() => b.app().facade.turns.get(operationId)?.state, (state) => state === 'done', 'the retried turn done')
    assert.equal(b.h.backend.openInputs.at(-1)!.cwd, '/room', 'the retry runs on the room directory (no new worktree)')
    assert.equal(b.worktree.prepares.length, 1)
  })
})

describe('the sub-path variant and a moved directory (design 011 N13 / L17 / L26)', () => {
  /** A real temporary repository root as the fake's `root` (its worktree paths then really lie under `<root>/.agents/worktrees/`, like git's). */
  async function repoRoom(t: TestContext, sub: string): Promise<Built & { readonly repo: string }> {
    const repo = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-subpath-'))
    t.after(() => { rmSync(repo, { recursive: true, force: true }) })
    // The room directory exists in the repository (tracked or not is `subdirs`' business); without it realpath falls back to the written path.
    mkdirSync(join(repo, sub))
    const b = await setup(t, { roomDir: `${repo}/${sub}` })
    // Like `git rev-parse --show-toplevel`: the root is a realpath (macOS's tmp is a `/var` → `/private/var` symlink).
    b.worktree.repos.clear()
    b.worktree.repos.set(`${repo}/${sub}`, realpathSync(repo))
    b.worktree.root = ''
    return { ...b, repo }
  }
  const worktreePath = (b: Built): string => b.h.backend.openInputs[0]!.cwd as string

  it('the room directory is a sub-directory of the repository: the worktree is created from the ROOT and the cwd is the same sub-path inside it', async (t) => {
    const { repo, ...b } = await repoRoom(t, 'sub')
    b.worktree.subdirs = ['sub']
    await post(b)
    await settled(b)
    assert.equal(b.worktree.prepares[0]!.repo, realpathSync(repo), 'the outer repository root, not the room directory')
    const path = `${realpathSync(repo)}/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(worktreePath(b), `${path}/sub`, 'the cwd is the sub-path inside the worktree')
    assert.equal(entryOf(b)?.worktreePath, path)
    assert.equal(logsOf(b, 'session.worktreeSubpathMissing').length, 0)
  })

  it('the sub-path does not exist in the worktree (untracked): the cwd is the worktree root and one session.worktreeSubpathMissing names it (L26)', async (t) => {
    const { repo, ...b } = await repoRoom(t, 'untracked')
    await post(b)
    await settled(b)
    assert.equal(worktreePath(b), `${realpathSync(repo)}/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`, 'the worktree root')
    const logged = logsOf(b, 'session.worktreeSubpathMissing')
    assert.equal(logged.length, 1)
    assert.equal(logged[0]!.data.rel, 'untracked')
  })

  it('a symlinked room directory is still a worktree of the real root, and the cwd is the real sub-path (realpath on both sides)', async (t) => {
    const repo = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-symlink-'))
    t.after(() => { rmSync(repo, { recursive: true, force: true }) })
    mkdirSync(join(repo, 'sub'))
    symlinkSync(join(repo, 'sub'), join(repo, 'link'))
    const b = await setup(t, { roomDir: join(repo, 'link') })
    b.worktree.repos.clear()
    b.worktree.repos.set(join(repo, 'link'), realpathSync(repo))
    b.worktree.root = ''
    b.worktree.subdirs = ['sub']
    await post(b)
    await settled(b)
    const real = realpathSync(repo)
    assert.equal(b.worktree.prepares[0]!.repo, real, '`--show-toplevel` answers the realpath (the fake mimics it)')
    assert.equal(worktreePath(b), `${real}/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}/sub`, 'the link resolves to the real sub-path')
  })

  it('the room directory moves within the same repository: the same worktree, the cwd becomes the new sub-path, nothing prepared or removed (L17)', async (t) => {
    const { repo, ...b } = await repoRoom(t, 'sub')
    mkdirSync(join(repo, 'other'))
    b.worktree.repos.set(`${repo}/other`, realpathSync(repo))
    b.worktree.subdirs = ['sub', 'other']
    await post(b)
    await settled(b)
    const path = `${realpathSync(repo)}/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    assert.equal(worktreePath(b), `${path}/sub`)

    await b.app().facade.rooms.setDefaultWorkingDir(b.roomId, `${repo}/other`)
    await post(b, 'moved')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'the session reopened on the new sub-path')
    await settled(b)
    assert.equal(b.worktree.prepares.length, 1, 'no new worktree')
    assert.deepEqual(b.worktree.removals, [], 'the old one stays')
    assert.equal(b.h.backend.openInputs[1]!.cwd, `${path}/other`)
    assert.equal(entryOf(b)?.worktreePath, path, 'the entry keeps the path')
  })

  it('the room directory moves to another repository: the old session is closed, its worktree and entry go, a new worktree is prepared from the new root (L17)', async (t) => {
    const b = await setup(t)
    await post(b)
    await settled(b)
    const first = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    b.worktree.repos.set('/other', '/other')
    await b.app().facade.rooms.setDefaultWorkingDir(b.roomId, '/other')
    await post(b, 'moved')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'the session reopened in the new repository')
    await settled(b)
    assert.deepEqual(b.worktree.prepares.map((prepared) => prepared.repo), ['/room', '/other'])
    assert.deepEqual(b.worktree.removals, [first], 'the old directory went')
    assert.ok(b.h.backend.disposedRooms.includes(`${b.botId}\u0000${b.roomId}`), 'the old session was closed through the adapter before its directory went')
    const second = `/other/.agents/worktrees/${b.worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    assert.equal(b.h.backend.openInputs[1]!.cwd, second)
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-2', worktreePath: second })
  })

  it('the room directory moves out of every repository: the old session is closed, its entry and directory go, and the session lives in the room directory as a legacy one (L17 → L12)', async (t) => {
    const b = await setup(t)
    await post(b)
    await settled(b)
    const first = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    b.worktree.repos.clear()
    await b.app().facade.rooms.setDefaultWorkingDir(b.roomId, '/plain')
    await post(b, 'moved')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'the session reopened in the room directory')
    await settled(b)
    assert.equal(b.worktree.prepares.length, 1, 'no worktree for a directory outside any repository')
    assert.deepEqual(b.worktree.removals, [first], 'the old directory went with its entry')
    assert.ok(b.h.backend.disposedRooms.includes(`${b.botId}\u0000${b.roomId}`), 'the old session was closed through the adapter before its directory went')
    assert.equal(b.h.backend.openInputs[1]!.cwd, '/plain')
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-2' }, 'the new id without a path: the row and the cwd agree again')
    assert.equal(logsOf(b, 'session.worktreeUnavailable').length, 1, 'one log for the directory that is no repository')
  })

  it('L16: the row names a worktree whose directory was deleted by hand → the session is replaced: closed through the adapter, the stale entry goes (its removal prunes), a fresh worktree, the new id + path in one entry', async (t) => {
    const b = await setup(t)
    await post(b)
    await settled(b)
    const first = `/room/.agents/worktrees/${b.worktree.prepares[0]!.branch.replaceAll('/', '-')}`
    b.worktree.missing.add(first)
    // `git worktree remove` of a gone directory throws (L15): the removal falls back to prune.
    b.worktree.failRemove = new Error('fatal: not a working tree')
    await post(b, 'again')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 2, 'a new session opened')
    await settled(b)
    b.worktree.failRemove = undefined
    assert.equal(b.worktree.prepares.length, 2, 'a fresh worktree (a new short id, a new branch)')
    assert.notEqual(b.worktree.prepares[1]!.branch, b.worktree.prepares[0]!.branch)
    const second = `/room/.agents/worktrees/${b.worktree.prepares[1]!.branch.replaceAll('/', '-')}`
    assert.equal(b.h.backend.openInputs[1]!.cwd, second, 'never the deleted directory')
    assert.ok(b.h.backend.disposedRooms.includes(`${b.botId}\u0000${b.roomId}`), 'the old session was closed through the adapter before its directory went')
    assert.deepEqual(b.worktree.removals, [], '`remove` threw: the directory was already gone')
    assert.deepEqual(b.worktree.prunes, ['/room'], 'so the repository\'s worktree list was pruned (L15)')
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-2', worktreePath: second }, 'the new id and the new path in one entry')
    const logged = logsOf(b, 'session.worktreeMissing')
    assert.equal(logged.length, 1, 'said once')
    assert.equal(logged[0]?.data.path, first)
  })
})


describe('the worktree outlives the process and the session cap (design 011 N7)', () => {
  it('after a restart the entry\'s worktree is the session\'s cwd again: nothing prepared, the session resumed in it', async (t) => {
    const b = await setup(t)
    await post(b)
    await settled(b)
    const path = b.h.backend.openInputs[0]!.cwd
    await b.h.restart()
    b.h.backend.reportSessions = 'open'
    await post(b, 'after the restart')
    await waitFor(() => b.h.backend.opens.length, (n) => n === 1, 'the session opened after the restart')
    await settled(b)
    assert.equal(b.h.backend.openInputs[0]!.cwd, path)
    assert.equal(b.worktree.prepares.length, 1, 'the worktree of the row is reused, not rebuilt')
    assert.deepEqual(entryOf(b), { roomId: b.roomId, sessionId: 'sess-1', worktreePath: path })
  })

  it('the session cap closes a session of a worktree without touching its entry or directory; the next turn resumes it there', async (t) => {
    const worktree = new FakeWorktree()
    const h = await createAppHarness({ sessionRow: true, worktree, maxOpenSessions: 1 })
    h.backend.reportSessions = 'open'
    t.after(async () => { await h.cleanup() })
    const { facade } = h.app()
    const bot = await facade.bots.create({ name: 'Ada' })
    const roomA = await facade.rooms.create({ name: 'A', memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: '/room/a' })
    const roomB = await facade.rooms.create({ name: 'B', memberIds: [bot.id], replyMode: 'mentions', defaultWorkingDir: '/room/b' })
    worktree.repos.set('/room/a', '/room/a')
    worktree.repos.set('/room/b', '/room/b')
    const postIn = (roomId: string) => facade.rooms.post({ roomId, authorId: 'human', text: '@Ada hi', commandId: commandId() }).then((posted) => posted.turns[0]!.operationId)
    const settledIn = (roomId: string) => waitFor(() => facade.turns.list(roomId).map((turn) => turn.state), (states) => states.length > 0 && states.every((state) => state === 'done'), 'done')
    await postIn(roomA.id)
    await settledIn(roomA.id)
    await postIn(roomB.id)
    await settledIn(roomB.id)
    assert.ok(h.logs.some((entry) => entry.event === 'backend.sessionEvicted'), 'room A\'s session made room for B')
    assert.deepEqual(worktree.removals, [], 'the cap is not a replacement')
    assert.equal(h.app().storage.backends.get(bot.id)?.sessions.length, 2, 'both entries stay')
    await postIn(roomA.id)
    await settledIn(roomA.id)
    assert.equal(h.backend.openInputs.length, 3)
    assert.equal(worktree.prepares.length, 2, 'no new worktree for the evicted session')
    assert.equal(h.backend.openInputs[2]!.cwd, h.backend.openInputs[0]!.cwd, 'resumed in its own worktree')
  })
})
