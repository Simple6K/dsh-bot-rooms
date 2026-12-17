/**
 * I16 / C15 through the RecordTable wrapper: first write = create (put), existing = update,
 * missing-key on update, overwrite on purpose, caller errors pass through, unsafe keys.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { cleanupHomes, createHarness } from './helpers/harness.ts'

const room = (id: string, name: string) => ({ id, name, memberIds: [] as string[], replyMode: 'mentions' as const })

test.after(async () => { await cleanupHomes() })

test('first write of a key goes through create (put); create refuses an existing key', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  assert.equal(storage.rooms.get('r1'), undefined)
  await storage.rooms.create('r1', room('r1', 'Room'))
  assert.deepEqual(storage.rooms.get('r1'), room('r1', 'Room'))
  assert.equal(storage.rooms.has('r1'), true)
  await assert.rejects(
    storage.rooms.create('r1', room('r1', 'Other')),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'InternalError' && /already exists/.test(error.message),
  )
  assert.equal(storage.rooms.get('r1')?.name, 'Room', 'the refused create did not overwrite')
})

test('update is a read-modify-write at the chain slot; update of a missing key is InternalError (missing-key)', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await assert.rejects(
    storage.rooms.update('r1', current => current),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'InternalError' && /missing record/.test(error.message),
  )
  await storage.rooms.create('r1', room('r1', 'Room'))
  // Ten concurrent updates of the same record all see their predecessor's result (single write chain).
  const results = await Promise.all([...Array(10).keys()].map(i => storage.rooms.update('r1', current => ({ ...current, memberIds: [...current.memberIds, `b${i}`] }))))
  assert.equal(results.at(-1)?.memberIds.length, 10)
  assert.equal(storage.rooms.get('r1')?.memberIds.length, 10)
  assert.deepEqual(storage.rooms.get('r1')?.memberIds, [...Array(10).keys()].map(i => `b${i}`))
})

test('replace overwrites on purpose, delete of an absent key is false, list / keys / size read in memory', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.backends.create('b1', { botId: 'b1', kind: 'dsh-agent', sessions: [], workers: [] })
  await storage.backends.replace('b1', { botId: 'b1', kind: 'dsh-agent', sessions: [], sessionId: 's1', workers: [] })
  assert.equal(storage.backends.get('b1')?.sessionId, 's1')
  assert.equal(await storage.backends.delete('b1'), true)
  assert.equal(await storage.backends.delete('b1'), false)
  await storage.rooms.create('r1', room('r1', 'One'))
  await storage.rooms.create('r2', room('r2', 'Two'))
  assert.equal(storage.rooms.size, 2)
  assert.deepEqual(storage.rooms.keys().sort(), ['r1', 'r2'])
  assert.deepEqual(storage.rooms.list().map(r => r.name).sort(), ['One', 'Two'])
})

test('a BotRoomsError thrown inside the caller\'s transform passes through unchanged', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.rooms.create('r1', room('r1', 'Room'))
  await assert.rejects(
    storage.rooms.update('r1', () => { throw new BotRoomsError('NotMember', 'b9') }),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'NotMember',
  )
  assert.deepEqual(storage.rooms.get('r1'), room('r1', 'Room'), 'a failed transform leaves the record untouched')
})

test('keys that are not path segments are rejected before any write', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  assert.throws(() => storage.bots.get('a/b'), /path-safe/)
  await assert.rejects(storage.bots.create('a:b', {
    id: 'a:b', name: 'X', avatarColor: '#000', homeDir: '/x', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false,
  }), /path-safe/)
  assert.equal(storage.bots.size, 0)
})
