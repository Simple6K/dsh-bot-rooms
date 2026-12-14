/**
 * client/store 「引用」 draft: one quote per room, replaced by a second pick, kept across snapshots
 * and room switches, cleared by the send; the post command carries `replyToPostId` only while a
 * quote is set.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { applySnapshot, clearQuote, selectRoom, setQuote } from '../../client/store/reducer.ts'
import { ClientStore } from '../../client/store/controller.ts'
import { initialClientState } from '../../client/store/state.ts'
import type { ReplyRefDto, StateDto } from '../../shared/protocol/dto.ts'
import type { Transport } from '../../client/transport/index.ts'
import type { CommandDto } from '../../shared/protocol/commands.ts'

const QUOTE: ReplyRefDto = { postId: 'p_7', botId: 'b1', name: 'Ada', excerpt: 'first answer' }
const OTHER: ReplyRefDto = { postId: 'p_8', botId: 'b2', name: 'Bob', excerpt: 'later' }
// r1 is listed, as a real `/state?roomId=r1` snapshot has it (design 002: a snapshot without the selected room clears the selection).
const snapshot: StateDto = { epoch: 'e', atSeq: 2, bots: [], rooms: [{ id: 'r1', name: 'R1', memberCount: 0, replyMode: 'mentions', unread: 0, postCount: 0, lastSeq: 0 }], posts: [], items: [], turns: [] }

test('one quote per room: a second pick replaces the first, another room has its own, clearing returns the same state when none is set', () => {
  let state = setQuote(initialClientState, 'r1', QUOTE)
  assert.equal(state.quotes.get('r1'), QUOTE)
  assert.equal(initialClientState.quotes.size, 0, 'the earlier state is not mutated')
  state = setQuote(state, 'r1', OTHER)
  assert.equal(state.quotes.get('r1'), OTHER)
  state = setQuote(state, 'r2', QUOTE)
  assert.deepEqual([...state.quotes.keys()], ['r1', 'r2'])
  state = clearQuote(state, 'r1')
  assert.equal(state.quotes.has('r1'), false)
  assert.equal(state.quotes.get('r2'), QUOTE)
  assert.equal(clearQuote(state, 'r1'), state, 'nothing to clear: the state object is reused')
})

test('a quote survives a snapshot and a room switch (the draft is the person\'s, not the host\'s)', () => {
  let state = setQuote(initialClientState, 'r1', QUOTE)
  state = applySnapshot(state, snapshot, 'r1')
  assert.equal(state.quotes.get('r1'), QUOTE)
  state = selectRoom(state, 'r2')
  assert.equal(state.quotes.get('r1'), QUOTE)
  assert.equal(state.quotes.get('r2'), undefined)
})

test('the store sets and clears the quote for its listeners, and the post command names the quoted post only while a quote is set', async () => {
  const commands: CommandDto[] = []
  const transport: Transport = {
    http: {
      ping: async () => ({ ok: true, version: 't', epoch: 'e' }),
      state: async () => snapshot,
      resource: async () => { throw new Error('not used') },
      command: async (command) => { commands.push(command); return { ok: true, commandId: command.commandId, result: { type: 'void' } } },
    },
    events: () => new Promise<void>(() => {}),
  }
  const store = new ClientStore({ transport, sleep: async () => {}, schedule: () => {}, logger: { error: () => {}, warn: () => {} } })
  let notified = 0
  store.subscribe(() => { notified += 1 })

  await store.send({ type: 'room.post', roomId: 'r1', text: 'plain' })
  assert.equal('replyToPostId' in commands[0]!, false)

  store.setQuote('r1', QUOTE)
  assert.equal(store.getSnapshot().quotes.get('r1'), QUOTE)
  assert.equal(notified, 1)
  await store.send({ type: 'room.post', roomId: 'r1', text: '第二段', replyToPostId: store.getSnapshot().quotes.get('r1')!.postId })
  assert.equal(commands[1]!.type === 'room.post' ? commands[1].replyToPostId : undefined, 'p_7')
  store.clearQuote('r1')
  assert.equal(store.getSnapshot().quotes.has('r1'), false)
  assert.equal(notified, 2)
  store.clearQuote('r1')
  assert.equal(notified, 2, 'a second clear changes nothing and notifies nobody')
})
