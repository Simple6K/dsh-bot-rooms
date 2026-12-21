/**
 * client/stream/quoteTarget: what a post's 「引用」 button quotes — a bot's message or card → that
 * bot; a turn notice → the bot of its turn (from the snapshot); nothing for the rest.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { quoteTargetOf } from '../../client/stream/quoteTarget.ts'
import type { PostDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

const base = { roomId: 'r1', seq: 1, createdAt: 0, kind: 'message' as const, text: 'a reply', turnOpId: undefined, card: undefined }
const turns = new Map<string, TurnBoardEntryDto>([['turn:p_1:ada', { operationId: 'turn:p_1:ada', roomId: 'r1', botId: 'ada', state: 'failed', since: 0, updatedAt: 0, postId: 'p_1' }]])
const bots = [{ id: 'ada', name: 'Ada' }]

test('a bot message or card quotes that bot; a turn notice quotes the bot of its turn; your own message has no bot; the rest has no target', () => {
  const reply: PostDto = { ...base, id: 'p_1', author: { kind: 'bot', botId: 'ada', name: 'Ada' } }
  assert.deepEqual(quoteTargetOf(reply, turns, bots), { postId: 'p_1', botId: 'ada', name: 'Ada', excerpt: 'a reply' })
  const card: PostDto = { ...base, id: 'p_2', kind: 'card', text: 'the task', author: { kind: 'bot', botId: 'ada', name: 'Ada' }, card: { type: 'worker', state: 'terminated', task: 'the task' } }
  assert.equal(quoteTargetOf(card, turns, bots)?.excerpt, 'the task')
  const notice: PostDto = { ...base, id: 'p_3', kind: 'system', text: 'Ada 回合失败：boom', turnOpId: 'turn:p_1:ada', author: { kind: 'system' } }
  assert.deepEqual(quoteTargetOf(notice, turns, bots), { postId: 'p_3', botId: 'ada', name: 'Ada', excerpt: 'Ada 回合失败：boom' })
  assert.equal(quoteTargetOf({ ...notice, turnOpId: 'turn:gone' }, turns, bots), undefined, 'a turn the snapshot does not carry')
  assert.equal(quoteTargetOf({ ...notice, turnOpId: undefined }, turns, bots), undefined, '「已交接给 X」 names nobody')
  assert.deepEqual(quoteTargetOf({ ...base, id: 'p_4', author: { kind: 'human' } }, turns, bots), { postId: 'p_4', name: '', excerpt: 'a reply' }, 'your own message: quoted, no bot')
})
