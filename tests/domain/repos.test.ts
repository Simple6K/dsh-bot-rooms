/**
 * shared/domain/repos (design 003 N4, relaxed 2026-12-18): a bot may dispatch into the room's directory
 * tree or one of its own directory trees; nothing else.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { repoAllowed, withinDirectory } from '../../shared/domain/index.ts'

test('withinDirectory: the root itself and anything below it; not a sibling sharing the prefix, not a `..` escape, not relative', () => {
  assert.equal(withinDirectory('/room', '/room'), true)
  assert.equal(withinDirectory('/room/', '/room'), true)
  assert.equal(withinDirectory('/room', '/room/sub/repo'), true)
  assert.equal(withinDirectory('/room', '/room2'), false)
  assert.equal(withinDirectory('/room', '/room2/repo'), false)
  assert.equal(withinDirectory('/room', '/room/../etc'), false)
  assert.equal(withinDirectory('/room/..', '/room/../etc'), false)
  assert.equal(withinDirectory('/room', 'room/sub'), false)
  assert.equal(withinDirectory(undefined, '/room/sub'), false)
})

test('repoAllowed: the room directory tree or one of the bot\'s own directory trees', () => {
  assert.equal(repoAllowed('/room/sub/repo', '/room', []), true)
  assert.equal(repoAllowed('/own/repo', '/room', ['/own']), true)
  assert.equal(repoAllowed('/own/nested/repo', '/room', ['/own/']), true)
  assert.equal(repoAllowed('/elsewhere/repo', '/room', ['/own']), false)
  assert.equal(repoAllowed('/own', undefined, ['/own']), true)
  assert.equal(repoAllowed('/room', undefined, []), false)
})

test('design 011 N12 · a repository inside a session worktree is refused even under an allowed root; the default (no worktrees) changes nothing', () => {
  const worktree = '/room/.agents/worktrees/bot-rooms-b1-0123456789ab'
  assert.equal(repoAllowed('/room/sub', '/room', []), true, 'without the list the rule is the old one')
  assert.equal(repoAllowed(worktree, '/room', [], [worktree]), false, 'the worktree root itself: a dispatch worktree created there would be nested')
  assert.equal(repoAllowed(`${worktree}/packages/app`, '/room', [], [worktree]), false, 'anything below it')
  assert.equal(repoAllowed(`${worktree}-other/sub`, '/room', [], [worktree]), true, 'a sibling sharing the prefix is not inside it (W-12 semantics)')
  assert.equal(repoAllowed('/room/sub', '/room', [], [worktree]), true, 'a sibling of the worktree directory is still allowed')
  assert.equal(repoAllowed('/room/.agents/worktrees', '/room', [], [worktree]), true, 'the parent of the worktree is not inside it')
  assert.equal(repoAllowed('/own/nested/repo', '/room', ['/own'], [worktree]), true, 'the other roots are untouched')
  // The exclusion comes first: a path inside a worktree is refused even when it is also one of the bot's own directories.
  assert.equal(repoAllowed(worktree, '/room', [worktree], [worktree]), false)
})
