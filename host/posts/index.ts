/**
 * host/posts (design 3.4 `PostsFacade`, I1, I14, I16): the single writer of table `posts`. `seq` is
 * allocated here as `lastSeq + 1` under a per-room lock (the in-memory chunk only advances after
 * the domain chain's disk write, so two overlapping appends would otherwise read the same `seq`);
 * chunk choice (`create` for a new chunk, `update` for the head) is `PostChunks`. Card patches go
 * through `domain.cardTransition`; the room of a post is found through a `postId → roomId` index
 * that is rebuilt lazily after a restart (the facade signature has no roomId — see the contract log).
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { cardTransition, type Card, type Post } from '../../shared/domain/index.ts'
import type { PostsFacade } from '../facade.ts'
import { toPost, type PostRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface PostsDeps {
  readonly storage: Pick<Storage, 'posts' | 'rooms'>
  readonly retry?: RetryOptions | undefined
  /** Called after every persisted write (RoomIndex / SSE); the executor is the only writer. */
  readonly onWrite?: ((roomId: string, post: Post, kind: 'append' | 'card') => void) | undefined
}

export function createPosts(deps: PostsDeps): PostsFacade {
  const chunks = deps.storage.posts
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const roomOf = new Map<string, PostRecord>()
  const locks = new Map<string, Promise<void>>()

  const serial = <T>(roomId: string, op: () => Promise<T>): Promise<T> => {
    const run = (locks.get(roomId) ?? Promise.resolve()).catch(() => undefined).then(op)
    locks.set(roomId, run.then(() => undefined, () => undefined))
    return run
  }

  const record = (post: Omit<Post, 'seq'>, seq: number): PostRecord => ({
    id: post.id,
    roomId: post.roomId,
    seq,
    author: post.author,
    kind: post.kind,
    text: post.text,
    createdAt: post.createdAt,
    ...(post.commandId === undefined ? {} : { commandId: post.commandId }),
    ...(post.card === undefined ? {} : { card: post.card as PostRecord['card'] }),
    ...(post.itemId === undefined ? {} : { itemId: post.itemId }),
    ...(post.dispatchId === undefined ? {} : { dispatchId: post.dispatchId }),
    ...(post.turnOpId === undefined ? {} : { turnOpId: post.turnOpId }),
    ...(post.replyTo === undefined ? {} : { replyTo: post.replyTo }),
    ...(post.notice === undefined ? {} : { notice: post.notice as PostRecord['notice'] }),
  })

  /** Finds the room of a post: the in-memory index first, then a scan of every room's chunks. */
  const locate = (postId: string): PostRecord | undefined => {
    const known = roomOf.get(postId)
    if (known !== undefined) return known
    for (const room of deps.storage.rooms.list()) {
      const found = chunks.get(room.id, postId)
      if (found !== undefined) {
        roomOf.set(postId, found)
        return found
      }
    }
    return undefined
  }

  async function append(roomId: string, post: Omit<Post, 'seq'>): Promise<Post> {
    const seq = chunks.lastSeq(roomId) + 1
    const next = record(post, seq)
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > LIMITS.postBytesMax) {
      throw new BotRoomsError('PostTooLarge', `${roomId}/${post.id}: ${String(post.text.length)} code units`)
    }
    await withStorageRetry(() => chunks.append(roomId, next), retry)
    roomOf.set(next.id, next)
    deps.onWrite?.(roomId, toPost(next), 'append')
    return toPost(next)
  }

  async function patchCard(current: PostRecord, patch: Partial<Card>): Promise<void> {
    if (current.card === undefined) throw new BotRoomsError('InvalidCardTransition', `${current.id}: not a card post`)
    const verdict = cardTransition(current.card as Card, patch)
    if (!verdict.ok) throw new BotRoomsError(verdict.code, `${current.id}: ${JSON.stringify(patch)}`)
    const { type: _type, ...fields } = patch as Record<string, unknown>
    const next = await withStorageRetry(() => chunks.patchCard(current.roomId, current.id, fields), retry)
    roomOf.set(current.id, next)
    deps.onWrite?.(current.roomId, toPost(next), 'card')
  }

  return {
    append: (roomId, post) => serial(roomId, () => append(roomId, post)),
    mutateCard: (postId, patch) => {
      const current = locate(postId)
      if (current === undefined) return Promise.reject(new BotRoomsError('PostNotFound', postId))
      return serial(current.roomId, () => patchCard(current, patch as Partial<Card>))
    },
    page: async (roomId, opts) => chunks.page(roomId, opts).posts.map(toPost),
    get: (postId) => {
      const found = locate(postId)
      return found === undefined ? undefined : toPost(found)
    },
    // Design 002 R5: the chunk records and the room's `postId → record` entries go together — a stale
    // entry would answer `get` with a post that no longer exists.
    async removeRoom(roomId) {
      const deleted = await withStorageRetry(() => chunks.deleteRoom(roomId), retry)
      for (const [postId, record] of [...roomOf]) {
        if (record.roomId === roomId) roomOf.delete(postId)
      }
      return deleted
    },
  }
}
