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
