/**
 * #2: the notice's wire-only `triggerSeq` is derived by `host/api/dto.ts` from the turn the notice names, on
 * both API read paths (`/state` and `/resource`); the stored post / record / domain never carry it.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PostRecord } from '../../host/storage/records.ts'
import { postToDto } from '../../host/api/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { StateDtoSchema } from '../../shared/protocol/dto.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

const base = { id: 'p1', roomId: 'r1', seq: 5, author: { kind: 'system' as const }, kind: 'system' as const, text: 'notice', createdAt: 1 }

describe('#2: the notice retry anchor on the wire', () => {
  it('postToDto adds triggerSeq to the turn-retry notices from the resolver; a missing anchor adds no key; mail-failed never asks', () => {
    const asked: string[] = []
    const triggerSeqOf = (operationId: string): number | undefined => {
      asked.push(operationId)
      return operationId === 'turn:source' ? 3 : undefined
    }
    const dto = (notice: PostRecord['notice']): ReturnType<typeof postToDto> => postToDto({ ...base, notice } as PostRecord, { triggerSeqOf })
    assert.deepEqual(dto({ kind: 'handoff-incomplete', turnOpId: 'turn:source' }).notice, { kind: 'handoff-incomplete', turnOpId: 'turn:source', triggerSeq: 3 })
    assert.deepEqual(dto({ kind: 'turn-failed', turnOpId: 'turn:source' }).notice, { kind: 'turn-failed', turnOpId: 'turn:source', triggerSeq: 3 })
    // A wake / card-less trigger / gone turn has no anchor: the key is absent, not null, and an older host's shape stays valid.
    const noAnchor = dto({ kind: 'turn-failed', turnOpId: 'turn:wake' })
    assert.deepEqual(noAnchor.notice, { kind: 'turn-failed', turnOpId: 'turn:wake' })
    assert.equal('triggerSeq' in (noAnchor.notice as object), false)
    // 「重发」 is not a turn retry: no resolver call, no anchor.
    const before = asked.length
    assert.deepEqual(dto({ kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' }).notice, { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' })
    assert.equal(asked.length, before, 'mail-failed does not ask for a turn anchor')
    // No resolver (the plain mapping) leaves the stored notice untouched.
    assert.deepEqual(postToDto({ ...base, notice: { kind: 'handoff-incomplete', turnOpId: 'turn:source' } } as PostRecord).notice, { kind: 'handoff-incomplete', turnOpId: 'turn:source' })
    // The mapping never mutates the stored record: the wire-only anchor is not written back.
    const record = { ...base, notice: { kind: 'handoff-incomplete', turnOpId: 'turn:source' } } as PostRecord
    postToDto(record, { triggerSeqOf })
    assert.equal('triggerSeq' in (record.notice as object), false)
  })

  it('a hand-off notice landing after the clear points at its trigger post before the point — on /state and /resource; handoff.retry is refused', async () => {
    const h = await createAppHarness()
    let filled = 0
    try {
      const app = h.app()
      const { facade, turns } = app
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      const room = await facade.rooms.create({ name: 'R', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
      // The global pending counter is full when Alice replies, so the hand-off to Bob cannot reserve.
      h.backend.script = async (botId, input) => {
        if (botId === alice.id && input.trigger.kind === 'post') {
          assert.equal(turns.addPending(LIMITS.globalPendingTurnsMax), true)
          filled = LIMITS.globalPendingTurnsMax
          return 'sure, @Bob can you take this?'
        }
        return 'bob here'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const turnOpId = posted.turns[0]!.operationId
      const triggerSeq = posted.post.seq
      await waitFor(async () => (await facade.posts.page(room.id)).filter((post) => post.notice?.kind === 'handoff-incomplete'), (list) => list.length === 1, 'the first incomplete hand-off notice')
      const service = createApiService({ app, atSeq: () => 0, epoch: () => 'e' })
      // Before the clear: the notice carries the trigger post's seq (its own seq is higher).
      const first = StateDtoSchema.parse(service.state(room.id)).posts.find((post) => post.notice?.kind === 'handoff-incomplete')
      assert.ok(first !== undefined)
      assert.ok(first.seq > triggerSeq, 'the notice post is above its trigger post')
      assert.deepEqual(first.notice, { kind: 'handoff-incomplete', turnOpId, triggerSeq })
      assert.equal(facade.rooms.get(room.id)?.clearPoint, undefined)

      // Clear while the pending counter is still full, then run the evaluation again: a second notice lands past the point.
      await facade.rooms.clearHistory(room.id)
      const point = facade.rooms.get(room.id)?.clearPoint
      assert.ok(point !== undefined)
      await assert.rejects(facade.rooms.enqueue({ type: 'handoff-eval', roomId: room.id, turnOpId }, 'user'))
      const notices = await waitFor(async () => (await facade.posts.page(room.id)).filter((post) => post.notice?.kind === 'handoff-incomplete'), (list) => list.length === 2, 'the second notice after the clear')
      const second = notices[1]!
      assert.ok(second.seq > point.seq, 'the second notice post is above the clear point')
      assert.ok(triggerSeq <= point.seq, 'its trigger post is at or below the clear point')

      const state = StateDtoSchema.parse(service.state(room.id))
      assert.deepEqual(state.room?.clearPoint, point)
      const stated = state.posts.find((post) => post.id === second.id)
      assert.deepEqual(stated?.notice, { kind: 'handoff-incomplete', turnOpId, triggerSeq })
      const page = await service.resource({ kind: 'post', roomId: room.id, limit: 100 })
      assert.ok(page !== undefined && page.kind === 'post')
      assert.deepEqual(page.posts.find((post) => post.id === second.id)?.notice, { kind: 'handoff-incomplete', turnOpId, triggerSeq })
      // The stored post / domain notice never carries the wire-only anchor.
      assert.deepEqual(second.notice, { kind: 'handoff-incomplete', turnOpId })

      // What the button would send is refused by the host's own guard — the client hides it because triggerSeq <= clearSeq.
      await assert.rejects(
        service.dispatch({ commandId: commandId(), type: 'handoff.retry', turnOpId }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && /before the room history was cleared/u.test(error.message),
      )
    } finally {
      if (filled > 0) h.app().facade.turns.releasePending(filled)
      await h.cleanup()
    }
  })
})
