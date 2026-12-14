/**
 * Post chunk navigation (design 1.4: 200 posts per record; I16: existing chunk → `update`, new
 * chunk → `put`/create, decided by the room executor through `append`). host/posts is the only
 * writer; this class is the shared read side for `/state`, `/resource` and the startup RoomIndex
 * rebuild. Every read is in-memory and synchronous (storage-domain keeps the whole table in memory).
 */
import { POSTS_PER_CHUNK } from '../../shared/protocol/constants.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { chunkKey, parseChunkKey, type PostChunkRecord, type PostRecord } from './records.ts'
import type { RecordTable } from './table.ts'

export interface AppendOutcome {
  readonly key: string
  readonly chunk: number
  /** true → a new record was `put`; false → the existing chunk was `update`d. */
  readonly created: boolean
}

export interface PostPage {
  /** Oldest → newest, every `seq` < `beforeSeq` when one was given. */
  readonly posts: readonly PostRecord[]
  /** `beforeSeq` of the next older page; undefined when the room history is exhausted. */
  readonly nextBeforeSeq: number | undefined
}

export class PostChunks {
  /** roomId → postId → chunk index; rebuilt lazily from the table and kept by `append`. */
  private readonly index = new Map<string, Map<string, number>>()

  private readonly table: RecordTable<PostChunkRecord>

  constructor(table: RecordTable<PostChunkRecord>) {
    this.table = table
  }

  /** Highest chunk of the room, or undefined for a room without posts. */
  head(roomId: string): PostChunkRecord | undefined {
    let best: PostChunkRecord | undefined
    for (const key of this.table.keys()) {
      const parsed = parseChunkKey(key)
      if (parsed === undefined || parsed.roomId !== roomId) continue
      if (best === undefined || parsed.chunk > best.chunk) best = this.table.get(key)
    }
    return best
  }

  /** Last allocated seq of the room; 0 for an empty room. The executor allocates `+1` (I1). */
  lastSeq(roomId: string): number {
    const head = this.head(roomId)
    return head?.posts.at(-1)?.seq ?? 0
  }

  chunkCount(roomId: string): number {
    let count = 0
    for (const key of this.table.keys()) {
      const parsed = parseChunkKey(key)
      if (parsed?.roomId === roomId) count += 1
    }
    return count
  }

  /** Every room that has a chunk record — what the startup orphan sweep compares against the `rooms` table (design 002). */
  roomIds(): string[] {
    const rooms = new Set<string>()
    for (const key of this.table.keys()) {
      const roomId = parseChunkKey(key)?.roomId
      if (roomId !== undefined) rooms.add(roomId)
    }
    return [...rooms]
  }

  /**
   * Append one post. The caller (room executor) has already allocated `seq` and validated size.
   * Head chunk full or absent → `create` a new record; otherwise `update` the head chunk.
   */
  async append(roomId: string, post: PostRecord): Promise<AppendOutcome> {
    const head = this.head(roomId)
    if (head === undefined || head.posts.length >= POSTS_PER_CHUNK) {
      const chunk = head === undefined ? 0 : head.chunk + 1
      const key = chunkKey(roomId, chunk)
      await this.table.create(key, { roomId, chunk, posts: [post] })
      this.indexOf(roomId).set(post.id, chunk)
      return { key, chunk, created: true }
    }
    const key = chunkKey(roomId, head.chunk)
    await this.table.update(key, current => ({ ...current, posts: [...current.posts, post] }))
    this.indexOf(roomId).set(post.id, head.chunk)
    return { key, chunk: head.chunk, created: false }
  }

  get(roomId: string, postId: string): PostRecord | undefined {
    const chunk = this.indexOf(roomId).get(postId)
    if (chunk === undefined) return undefined
    return this.table.get(chunkKey(roomId, chunk))?.posts.find(post => post.id === postId)
  }

  /**
   * Replace the card of one post inside its chunk (I14: the only mutable field). Transition
   * validity is the caller's (`domain.cardTransition`); storage only locates and writes.
   * Throws PostNotFound.
   */
  async patchCard(roomId: string, postId: string, patch: Readonly<Record<string, unknown>>): Promise<PostRecord> {
    const chunk = this.indexOf(roomId).get(postId)
    if (chunk === undefined) throw new BotRoomsError('PostNotFound', `${roomId}/${postId}`)
    const key = chunkKey(roomId, chunk)
    const { type: _typeChange, ...fields } = patch
    const next = await this.table.update(key, current => {
      const position = current.posts.findIndex(post => post.id === postId)
      if (position < 0) throw new BotRoomsError('PostNotFound', `${roomId}/${postId}`)
      const post = current.posts[position]!
      if (post.card === undefined) throw new BotRoomsError('InvalidCardTransition', `${roomId}/${postId}: not a card post`)
      // The caller validated the transition (domain.cardTransition); only the same-type fields land.
      const card = { ...post.card, ...fields } as PostRecord['card']
      const posts = current.posts.slice()
      posts[position] = { ...post, card }
      return { ...current, posts }
    })
    return next.posts.find(post => post.id === postId) as PostRecord
  }

  /** Every post of the room, oldest → newest. */
  all(roomId: string): PostRecord[] {
    const chunks: PostChunkRecord[] = []
    for (const key of this.table.keys()) {
      const parsed = parseChunkKey(key)
      if (parsed?.roomId === roomId) chunks.push(this.table.get(key) as PostChunkRecord)
    }
    chunks.sort((a, b) => a.chunk - b.chunk)
    return chunks.flatMap(chunk => chunk.posts)
  }

  /**
   * Design 002 R5: deletes every chunk record of the room and drops its in-memory index — left in
   * place, a stale entry would send `patchCard` at a missing record (InternalError, not PostNotFound).
   * Returns the number of records deleted; 0 for a room without chunks. A missing room is not an
   * error here — the room row is the caller's business.
   */
  async deleteRoom(roomId: string): Promise<number> {
    const keys = this.table.keys().filter((key) => parseChunkKey(key)?.roomId === roomId)
    let deleted = 0
    for (const key of keys) {
      if (await this.table.delete(key)) deleted += 1
    }
    this.index.delete(roomId)
    return deleted
  }

  /** Newest-last page: the `limit` posts before `beforeSeq` (default: everything up to the end). */
  page(roomId: string, opts?: { readonly beforeSeq?: number | undefined; readonly limit?: number | undefined }): PostPage {
    const before = opts?.beforeSeq
    const limit = opts?.limit ?? POSTS_PER_CHUNK
    const posts = this.all(roomId).filter(post => before === undefined || post.seq < before)
    const slice = posts.slice(Math.max(0, posts.length - limit))
    const exhausted = posts.length === slice.length
    return { posts: slice, nextBeforeSeq: exhausted || slice.length === 0 ? undefined : slice[0]!.seq }
  }

  /** Last `limit` posts, newest last — the first screen and the RoomIndex rebuild input. */
  tail(roomId: string, limit: number): PostRecord[] {
    return this.page(roomId, { limit }).posts as PostRecord[]
  }

  private indexOf(roomId: string): Map<string, number> {
    let index = this.index.get(roomId)
    if (index === undefined) {
      index = new Map()
      for (const key of this.table.keys()) {
        const parsed = parseChunkKey(key)
        if (parsed?.roomId !== roomId) continue
        for (const post of (this.table.get(key) as PostChunkRecord).posts) index.set(post.id, parsed.chunk)
      }
      this.index.set(roomId, index)
    }
    return index
  }
}
