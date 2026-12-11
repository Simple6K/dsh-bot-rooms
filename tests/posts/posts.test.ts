/**
 * host/posts: the single writer (I1 seq monotonic under concurrency, I16 chunk switch at 201,
 * I14 card patch rules).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { POSTS_PER_CHUNK } from '../../shared/protocol/constants.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { Post } from '../../shared/domain/types.ts'
import { createPosts } from '../../host/posts/index.ts'
import { cleanupHomes, createHarness } from '../storage/helpers/harness.ts'

describe('host/posts', () => {
  it('seq is strictly monotonic with no gaps even when appends overlap; the 201st post opens a new chunk through create (I1, I16)', async () => {
    const h = await createHarness()
    try {
      const storage = await h.open()
      const written: string[] = []
      const posts = createPosts({ storage, onWrite: (roomId, post) => { written.push(`${roomId}:${String(post.seq)}`) } })
      await storage.rooms.create('r1', { id: 'r1', name: 'r1', memberIds: [], replyMode: 'mentions', designatedBotId: undefined, defaultWorkingDir: undefined })
      const post = (id: string): Omit<Post, 'seq'> => ({ id, roomId: 'r1', author: { kind: 'human' }, kind: 'message', text: id, createdAt: 1, commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined })
      const batch = Array.from({ length: 30 }, (_, i) => posts.append('r1', post(`p${String(i)}`) ))
      const landed = await Promise.all(batch)
      assert.deepEqual(landed.map((entry) => entry.seq), Array.from({ length: 30 }, (_, i) => i + 1))
      for (let i = 30; i < POSTS_PER_CHUNK + 5; i += 1) await posts.append('r1', post(`p${String(i)}`) )
      assert.equal(storage.posts.chunkCount('r1'), 2)
      const last = await posts.append('r1', post('last') )
      assert.equal(last.seq, POSTS_PER_CHUNK + 6)
      assert.equal(posts.get('p0')?.seq, 1)
      assert.equal(posts.get('nope'), undefined)
      const page = await posts.page('r1', { limit: 10 })
      assert.equal(page[0]!.seq, POSTS_PER_CHUNK - 3)
      assert.equal(written.length, POSTS_PER_CHUNK + 6)
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })

  it('mutateCard applies the 4.5 table through domain.cardTransition and refuses the rest (I14)', async () => {
    const h = await createHarness()
    try {
      const storage = await h.open()
      const posts = createPosts({ storage })
      await storage.rooms.create('r2', { id: 'r2', name: 'r2', memberIds: [], replyMode: 'mentions', designatedBotId: undefined, defaultWorkingDir: undefined })
      await posts.append('r2', { id: 'c1', roomId: 'r2', author: { kind: 'system' }, kind: 'card', text: '', createdAt: 1, commandId: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined, card: { type: 'approval', state: 'pending', toolName: 'bash' } })
      await posts.mutateCard('c1', { state: 'allowed', decision: 'allow' })
      assert.deepEqual(posts.get('c1')!.card, { type: 'approval', state: 'allowed', toolName: 'bash', decision: 'allow' })
      await assert.rejects(posts.mutateCard('c1', { state: 'rejected' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'InvalidCardTransition')
      await assert.rejects(posts.mutateCard('missing', { state: 'allowed' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'PostNotFound')
      await posts.append('r2', { id: 'm1', roomId: 'r2', author: { kind: 'human' }, kind: 'message', text: 'plain', createdAt: 2, commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined })
      await assert.rejects(posts.mutateCard('m1', { state: 'allowed' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'InvalidCardTransition')
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })
})
