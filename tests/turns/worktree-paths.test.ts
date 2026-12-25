/**
 * Design 011 (N12 / N13 / §4.3): the pure path facts and the cwd decision table — `subpathOf` (the sub-path variant,
 * realpath on both sides, L26), `repoRootOfPath`, `sessionWorktreeBotIdOf` (the sweep's name rule: a session's
 * `bot-rooms-<botId>-…` yes, a dispatch's `bot-rooms-disp_…` never), and `cwdPlanOf` over the row entry / the prepared
 * table / the repository root (N8 legacy, L12 no repository, L13 refused, L17 replaced).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cwdPlanOf } from '../../host/turns/worktree.ts'
import { realpathDeep, realpathOr, repoRootOfPath, sessionBranchOf, sessionWorktreeBotIdOf, subpathOf } from '../../host/worktree-paths.ts'

const WT = '/repo/.agents/worktrees/bot-rooms-bot_1-0123456789ab'

describe('subpathOf (design 011 N13 / L26)', () => {
  it('the room directory is the root → the worktree root, rel empty; a sub-directory → the same sub-path inside; a missing one → the root, flagged', () => {
    assert.deepEqual(subpathOf(WT, '/repo', '/repo', () => true), { cwd: WT, rel: '', missing: false })
    assert.deepEqual(subpathOf(WT, '/repo/sub/dir', '/repo', () => true), { cwd: `${WT}/sub/dir`, rel: 'sub/dir', missing: false })
    assert.deepEqual(subpathOf(WT, '/repo/untracked', '/repo', () => false), { cwd: WT, rel: 'untracked', missing: true })
    // A directory outside the repository (a bot's own first directory while the worktree is the room's) is no sub-path.
    assert.deepEqual(subpathOf(WT, '/elsewhere', '/repo', () => true), { cwd: WT, rel: '', missing: false })
  })

  it('realpathOr keeps a path it cannot resolve (a test double\'s directory, a directory that is gone)', () => {
    assert.equal(realpathOr('/definitely/not/here'), '/definitely/not/here')
    assert.equal(realpathOr('/tmp'), realpathOr('/tmp'), 'resolves when it can')
    // Through the deepest existing ancestor: a path that does not exist yet under a symlinked prefix still compares equal.
    assert.equal(realpathDeep('/tmp/not-here/deeper'), `${realpathOr('/tmp')}/not-here/deeper`)
    assert.equal(realpathDeep('/tmp'), realpathOr('/tmp'))
  })
})

describe('repoRootOfPath / sessionWorktreeBotIdOf / sessionBranchOf', () => {
  it('the repository root is the prefix before the worktree directory; other shapes answer undefined', () => {
    assert.equal(repoRootOfPath(WT), '/repo')
    assert.equal(repoRootOfPath('/repo/elsewhere/x'), undefined)
  })

  it('a session worktree names its bot, a dispatch\'s never, and nothing nested or elsewhere (§4.4 ③)', () => {
    assert.equal(sessionWorktreeBotIdOf(WT, '/repo', ['bot_1', 'bot_2']), 'bot_1')
    assert.equal(sessionWorktreeBotIdOf('/repo/.agents/worktrees/bot-rooms-disp_9-0123456789ab', '/repo', ['bot_1', 'disp_9']), undefined, 'a dispatch directory is never a session\'s')
    assert.equal(sessionWorktreeBotIdOf(`${WT}/sub`, '/repo', ['bot_1']), undefined, 'something inside the worktree')
    assert.equal(sessionWorktreeBotIdOf('/other/.agents/worktrees/bot-rooms-bot_1-0123456789ab', '/repo', ['bot_1']), undefined, 'another repository')
    assert.equal(sessionWorktreeBotIdOf(WT, '/repo', ['bot_2']), undefined, 'a bot nobody knows any more')
    assert.match(sessionBranchOf('bot_1'), /^bot-rooms\/bot_1-[0-9a-f]{12}$/u)
  })
})

describe('cwdPlanOf (design 011 §4.3 sessionCwdOf)', () => {
  // The sub-path is recomputed through the real file system (`existsSync`): `/repo/...` does not exist here, so a
  // sub-path room directory falls back to the worktree root (L26) in this table; the harness tests cover the real case.
  it('no directory → cwd undefined; refused (L13) → the room directory; a prepared worktree → its cwd', () => {
    assert.deepEqual(cwdPlanOf({ base: undefined, entry: undefined, prepared: undefined, refused: false, root: undefined }), { kind: 'cwd', cwd: undefined })
    assert.deepEqual(cwdPlanOf({ base: '/room', entry: undefined, prepared: { path: WT, cwd: WT }, refused: true, root: '/repo' }), { kind: 'cwd', cwd: '/room' })
    assert.deepEqual(cwdPlanOf({ base: '/repo', entry: undefined, prepared: { path: WT, cwd: WT }, refused: false, root: '/repo' }), { kind: 'cwd', cwd: WT })
    // The repository could not be resolved this time: the prepared directory is still a cwd (its root).
    assert.deepEqual(cwdPlanOf({ base: '/repo/sub', entry: undefined, prepared: { path: WT, cwd: `${WT}/sub` }, refused: false, root: undefined }), { kind: 'cwd', cwd: WT })
  })

  it('a legacy entry (no path) → the room directory whatever the repository (N8); no entry and a repository → prepare (C3); no repository → the room directory (L12)', () => {
    assert.deepEqual(cwdPlanOf({ base: '/room', entry: { roomId: 'r', sessionId: 's' }, prepared: undefined, refused: false, root: '/room' }), { kind: 'cwd', cwd: '/room' })
    assert.deepEqual(cwdPlanOf({ base: '/room', entry: undefined, prepared: undefined, refused: false, root: '/room' }), { kind: 'prepare', root: '/room' })
    assert.deepEqual(cwdPlanOf({ base: '/room', entry: undefined, prepared: undefined, refused: false, root: undefined }), { kind: 'cwd', cwd: '/room' })
  })

  it('an entry with a path inside the current repository → resumed in it; in another repository → replaced (L17)', () => {
    assert.deepEqual(cwdPlanOf({ base: '/repo', entry: { roomId: 'r', sessionId: 's', worktreePath: WT }, prepared: undefined, refused: false, root: '/repo', exists: () => true }), { kind: 'cwd', cwd: WT })
    assert.deepEqual(cwdPlanOf({ base: '/other/sub', entry: { roomId: 'r', sessionId: 's', worktreePath: WT }, prepared: undefined, refused: false, root: '/other' }), { kind: 'prepare', root: '/other', stale: WT })
    // L16: the directory was deleted by hand → replaced like one of another repository, never resumed in.
    assert.deepEqual(cwdPlanOf({ base: '/repo', entry: { roomId: 'r', sessionId: 's', worktreePath: WT }, prepared: undefined, refused: false, root: '/repo', exists: () => false }), { kind: 'prepare', root: '/repo', stale: WT })
    assert.deepEqual(cwdPlanOf({ base: '/repo', entry: { roomId: 'r', sessionId: 's', worktreePath: WT }, prepared: undefined, refused: false, root: '/repo', exists: () => true }), { kind: 'cwd', cwd: WT })
    // L17 → L12: the room directory left every repository while the row still names a worktree → the entry and its
    // directory go, the session opens in the room directory (the row never names a worktree the session is not in).
    assert.deepEqual(cwdPlanOf({ base: '/plain', entry: { roomId: 'r', sessionId: 's', worktreePath: WT }, prepared: undefined, refused: false, root: undefined }), { kind: 'replace', cwd: '/plain', stale: WT })
  })
})
