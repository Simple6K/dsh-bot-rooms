/**
 * Design 1.4 / I16: 200 posts per chunk record. First post → create (put), the next 199 → update,
 * post 201 → create of the next chunk; all reads are in-memory; the index survives a restart.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { POSTS_PER_CHUNK } from '../../shared/protocol/constants.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { chunkKey } from '../../host/storage/records.ts'
import { cleanupHomes, createHarness, post } from './helpers/harness.ts'

test.after(async () => { await cleanupHomes() })

test('first write of a chunk is a create, the following posts update it, post 201 creates the next chunk', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  assert.equal(storage.posts.head('r1'), undefined)
  assert.equal(storage.posts.lastSeq('r1'), 0)
  const first = await storage.posts.append('r1', post('p1', 'r1', 1))
  assert.deepEqual(first, { key: chunkKey('r1', 0), chunk: 0, created: true })
  const second = await storage.posts.append('r1', post('p2', 'r1', 2))
  assert.equal(second.created, false)
  assert.equal(second.chunk, 0)
  for (let seq = 3; seq <= POSTS_PER_CHUNK; seq += 1) {
    assert.equal((await storage.posts.append('r1', post(`p${seq}`, 'r1', seq))).created, false)
  }
  assert.equal(storage.posts.chunkCount('r1'), 1)
  const next = await storage.posts.append('r1', post(`p${POSTS_PER_CHUNK + 1}`, 'r1', POSTS_PER_CHUNK + 1))
  assert.equal(next.created, true)
  assert.equal(next.chunk, 1)
  assert.equal(storage.posts.chunkCount('r1'), 2)
  assert.equal(storage.posts.lastSeq('r1'), POSTS_PER_CHUNK + 1)
  assert.equal(storage.posts.head('r1')?.posts.length, 1)
  assert.equal((await storage.posts.append('r2', post('px', 'r2', 1))).chunk, 0, 'another room starts its own chunk 0')
  assert.equal(storage.posts.chunkCount('r1'), 2)
})

test('reads: get, all, tail and paging before a seq', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  for (let seq = 1; seq <= 450; seq += 1) await storage.posts.append('r1', post(`p${seq}`, 'r1', seq))
  assert.equal(storage.posts.get('r1', 'p201')?.seq, 201)
  assert.equal(storage.posts.get('r1', 'nope'), undefined)
  const all = storage.posts.all('r1')
  assert.equal(all.length, 450)
  assert.equal(all[0]?.seq, 1)
  assert.equal(all.at(-1)?.seq, 450)
  const tail = storage.posts.tail('r1', 200)
  assert.equal(tail.length, 200)
  assert.equal(tail[0]?.seq, 251)
  assert.equal(tail.at(-1)?.seq, 450)
  const page = storage.posts.page('r1', { beforeSeq: 251, limit: 200 })
  assert.deepEqual(page.posts.map(p => p.seq), [...Array(200).keys()].map(i => i + 51))
  assert.equal(page.nextBeforeSeq, 51)
  const last = storage.posts.page('r1', { beforeSeq: 51, limit: 200 })
  assert.equal(last.posts.length, 50)
  assert.equal(last.nextBeforeSeq, undefined, 'history exhausted')
})

test('patchCard changes only the card of one post inside its chunk', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.posts.append('r1', { ...post('p1', 'r1', 1), kind: 'card', card: { type: 'approval', state: 'pending', toolName: 'Bash' } })
  await storage.posts.append('r1', post('p2', 'r1', 2))
  const patched = await storage.posts.patchCard('r1', 'p1', { state: 'allowed', decision: 'allow' })
  assert.deepEqual(patched.card, { type: 'approval', state: 'allowed', toolName: 'Bash', decision: 'allow' })
  assert.deepEqual(storage.posts.get('r1', 'p1'), patched)
  assert.equal(storage.posts.get('r1', 'p2')?.card, undefined)
  await assert.rejects(
    storage.posts.patchCard('r1', 'p2', { state: 'allowed' }),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'InvalidCardTransition',
  )
  await assert.rejects(
    storage.posts.patchCard('r1', 'ghost', { state: 'allowed' }),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'PostNotFound',
  )
  // The card type itself cannot be changed through a patch.
  const same = await storage.posts.patchCard('r1', 'p1', { type: 'question', state: 'rejected' } as never)
  assert.equal(same.card?.type, 'approval')
  assert.equal(same.card?.state, 'rejected', 'state validity is the caller\'s (domain.cardTransition)')
})

test('after a restart the chunks and the post index are rebuilt from the persisted records', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  for (let seq = 1; seq <= POSTS_PER_CHUNK + 5; seq += 1) await storage.posts.append('r1', post(`p${seq}`, 'r1', seq))
  const after = await h.restart()
  assert.equal(after.posts.chunkCount('r1'), 2)
  assert.equal(after.posts.lastSeq('r1'), POSTS_PER_CHUNK + 5)
  assert.equal(after.posts.get('r1', 'p3')?.seq, 3)
  const appended = await after.posts.append('r1', post(`p${POSTS_PER_CHUNK + 6}`, 'r1', POSTS_PER_CHUNK + 6))
  assert.equal(appended.created, false, 'the reopened head chunk is updated, not recreated')
  assert.equal(after.posts.all('r1').length, POSTS_PER_CHUNK + 6)
})

test('deleteRoom (design 002 S1): every chunk of the room goes with its index, other rooms stay, a room without chunks is 0', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  for (let seq = 1; seq <= POSTS_PER_CHUNK + 5; seq += 1) await storage.posts.append('r1', post(`p${seq}`, 'r1', seq))
  await storage.posts.append('r1', { ...post(`p${POSTS_PER_CHUNK + 6}`, 'r1', POSTS_PER_CHUNK + 6), kind: 'card', card: { type: 'approval', state: 'pending', toolName: 'Bash' } })
  await storage.posts.append('r2', post('px', 'r2', 1))
  // Warm the in-memory index of both rooms before deleting anything.
  assert.equal(storage.posts.get('r1', 'p201')?.seq, 201)
  assert.equal(storage.posts.get('r2', 'px')?.seq, 1)
  assert.equal(await storage.posts.deleteRoom('r1'), 2, 'two chunk records of r1 deleted')
  assert.equal(storage.posts.all('r1').length, 0)
  assert.equal(storage.posts.chunkCount('r1'), 0)
  assert.equal(storage.posts.head('r1'), undefined)
  assert.equal(storage.posts.lastSeq('r1'), 0)
  assert.equal(storage.posts.get('r1', 'p1'), undefined, 'the index does not answer for a deleted post')
  assert.equal(storage.posts.page('r1').posts.length, 0)
  // The index was dropped, not just the records: a patch of a deleted post is PostNotFound, never a missing-record write.
  await assert.rejects(
    storage.posts.patchCard('r1', `p${POSTS_PER_CHUNK + 6}`, { state: 'cancelled' }),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'PostNotFound',
  )
  assert.equal(storage.posts.all('r2').length, 1, 'another room keeps its chunks')
  assert.equal(storage.posts.get('r2', 'px')?.seq, 1)
  assert.equal(await storage.posts.deleteRoom('r1'), 0, 'a second delete finds nothing')
  assert.equal(await storage.posts.deleteRoom('no-such-room'), 0, 'a missing room is not an error')
  assert.equal(await storage.posts.deleteRoom('r2'), 1)
  assert.equal(storage.posts.all('r2').length, 0)
  const after = await h.restart()
  assert.equal(after.posts.chunkCount('r1') + after.posts.chunkCount('r2'), 0, 'nothing comes back after a restart')
})
