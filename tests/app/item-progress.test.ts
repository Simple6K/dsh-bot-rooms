import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { TurnFailed } from '../../host/ports.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

async function setup(t: TestContext) {
  const h = await createAppHarness()
  t.after(() => h.cleanup())
  const { items, facade } = h.app()
  const bot = await facade.bots.create({ name: '大肥鱼一号' })
  const { id: roomId } = await facade.rooms.create({ name: '诗社', memberIds: [bot.id], replyMode: 'mentions' })
  const post = () => facade.rooms.post({ roomId, text: '@大肥鱼一号 写一首诗，要求7律', authorId: 'human', commandId: commandId() })
  const status = () => h.app().items.list(roomId)[0]?.status
  return { h, post, items, facade, roomId, status, bot }
}

test('a direct answer without tool calls goes from planned through working to done, without another wake', async t => {
  const { h, items, facade, post, status } = await setup(t)
  const open = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<string>()
  h.backend.openGate = open.promise
  h.backend.script = () => reply.promise
  const result = await post()
  assert.equal(status(), 'planned')
  open.resolve()
  await waitFor(status, s => s === 'working')
  reply.resolve('一夜江风吹客梦，半窗山月照归舟。')
  await waitFor(status, s => s === 'done')
  const item = items.list()[0]!
  assert.equal(item.sourcePostId, result.post.id)
  assert.equal(items.detail(item.id)?.closedBy?.kind, 'system')
  assert.deepEqual(items.events(item.id).map(e => [e.kind, e.data.to, e.mail]), [
    ['made', undefined, null], ['status', 'working', null], ['status', 'done', null],
  ])
  assert.equal(facade.turns.list().length, 1)
  await h.restart()
  assert.equal(status(), 'done')
  assert.equal(h.app().items.events(item.id).length, 3)
})

test('startup repairs an existing made-only item from a persisted reply and only once', async t => {
  const { h, items, post, status, roomId, bot } = await setup(t)
  const result = await post()
  await waitFor(status, s => s === 'done')
  const item = items.list()[0]!
  await h.app().storage.items.update(item.id, current => {
    const made = current.events[0]!
    return { ...current, events: [made], version: 1, lastEventId: made.id, status: 'planned', closedAt: undefined, closedBy: undefined }
  })
  const actor = { kind: 'bot', botId: bot.id } as const
  const manual = await items.create({ roomId, ownerBotId: bot.id, title: 'manual', actor })
  await h.restart()
  const repaired = h.app().items
  assert.equal(repaired.get(item.id)?.status, 'done')
  assert.equal(repaired.get(manual.id)?.status, 'planned')
  assert.equal(repaired.events(item.id).at(-1)?.data.turnOpId, result.turns[0]!.operationId)
  await h.restart()
  assert.equal(h.app().items.events(item.id).length, 2)
  assert.equal(h.backend.deliveries.length, 1)
})

test('an unsuccessful attempt waits for retry, an empty answer never finishes the item', async t => {
  const { h, facade, post, status } = await setup(t)
  h.backend.script = () => { throw new TurnFailed('no answer') }
  const result = await post()
  await waitFor(status, s => s === 'waiting')
  h.backend.script = () => '   '
  await facade.turns.retry(result.turns[0]!.operationId)
  await waitFor(() => facade.turns.list()[0], turn => turn?.state === 'done' && turn.handoffEvaluated)
  await waitFor(status, s => s === 'waiting')
})

for (const action of ['waiting', 'needs_you', 'ask', 'canceled'] as const) {
  test('direct reply and restart preserve ' + action, async t => {
    const { h, items, facade, post, status } = await setup(t)
    h.backend.script = async botId => {
      const actor = { kind: 'bot', botId } as const
      const id = items.list()[0]!.id
      if (action === 'ask') await items.ask(id, [{ prompt: 'which?', options: ['A','B'], multi: undefined, recommended: 1 }], actor)
      else await items.transition(id, action, actor)
      return '请确认'
    }
    await post()
    await waitFor(() => facade.turns.list()[0], turn => turn?.handoffEvaluated === true)
    const expected = action === 'ask' ? 'working' : action
    assert.equal(status(), expected)
    await h.restart()
    assert.equal(status(), expected)
  })
}

test('delayed working write racing with failed settlement stays waiting and never reverts to working', async t => {
  const { h, items, facade, post, status } = await setup(t)
  const workingEntered = Promise.withResolvers<void>()
  const releaseWorking = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<string>()
  h.backend.script = () => reply.promise

  const table = h.app().storage.items
  const origUpdate = table.update.bind(table)
  let heldOnce = false
  table.update = async (id, fn) => {
    if (!heldOnce) {
      heldOnce = true
      workingEntered.resolve()
      await releaseWorking.promise
    }
    return origUpdate(id, fn)
  }

  await post()
  await workingEntered.promise
  reply.reject(new TurnFailed('boom'))
  await waitFor(() => facade.turns.list()[0], turn => turn?.state === 'failed')

  releaseWorking.resolve()
  await waitFor(status, s => s === 'waiting')

  const item = items.list()[0]!
  assert.equal(status(), 'waiting')
  assert.deepEqual(items.events(item.id).map(e => [e.kind, e.data.to]), [
    ['made', undefined], ['status', 'waiting'],
  ])

  // A late stale delivered notification after waiting has already landed must never revert to working.
  const failedTurn = facade.turns.list()[0]!
  await items.syncTurn({ ...failedTurn, state: 'delivered' })
  assert.equal(status(), 'waiting')
  assert.equal(items.events(item.id).length, 2)
})

test('startup replyOf ignores system and card posts carrying the same turnOpId appended after a bot reply', async t => {
  const { h, items, post, status, roomId, bot } = await setup(t)
  const result = await post()
  await waitFor(status, s => s === 'done')
  const item = items.list()[0]!
  const turnOpId = result.turns[0]!.operationId
  await h.app().storage.items.update(item.id, current => {
    const made = current.events[0]!
    return { ...current, events: [made], version: 1, lastEventId: made.id, status: 'planned', closedAt: undefined, closedBy: undefined }
  })
  await h.app().posts.append(roomId, {
    id: 'p_sys_same_turn', roomId, author: { kind: 'system' }, kind: 'system', text: 'system notice',
    createdAt: Date.now(), commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId,
  })
  await h.app().posts.append(roomId, {
    id: 'p_card_same_turn', roomId, author: { kind: 'bot', botId: bot.id, name: bot.name }, kind: 'card', text: 'card notice',
    createdAt: Date.now(), commandId: undefined,
    card: { type: 'approval', state: 'allowed', toolName: 'shell', decision: 'allow' },
    itemId: undefined, dispatchId: undefined, turnOpId,
  })
  await h.restart()
  assert.equal(h.app().items.get(item.id)?.status, 'done')
  assert.equal(h.app().items.events(item.id).at(-1)?.data.turnOpId, turnOpId)
})
