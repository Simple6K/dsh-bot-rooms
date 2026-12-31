import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createAppHarness } from '../helpers/app-harness.ts'

async function setup(t: TestContext) {
  const h = await createAppHarness()
  t.after(() => h.cleanup())
  const { items, storage, facade } = h.app()
  const { id: botId } = await facade.bots.create({ name: 'Ada' })
  const { id: roomId } = await facade.rooms.create({ name: 'R', memberIds: [botId], replyMode: 'mentions' })
  const actor = { kind: 'bot', botId } as const
  const create = (sourcePostId: string) => items.create({
    roomId, ownerBotId: botId, sourcePostId, title: 'first', mail: false, actor: { kind: 'human' },
  })
  const split = { isTask: true, botId, title: 'model title', description: 'model text' } as const
  return { items, storage, create, actor, split, facade, logs: h.logs }
}

test('made without mail, concurrent idempotence, atomic reclaim and I7 between cancel and delete', async t => {
  const { items, create, storage, actor, logs, facade } = await setup(t)
  const [a, b] = await Promise.all([create('p'), create('p')])
  assert.equal(a.id, b.id)
  assert.equal(items.events(a.id)[0]?.mail, null)
  assert.equal(facade.turns.list().length, 0)
  const remove = storage.items.delete.bind(storage.items)
  storage.items.delete = async id => {
    assert.equal(items.get(id)?.status, 'canceled')
    assert.equal(items.events(id).at(-1)?.actor.kind, 'system')
    await assert.rejects(items.edit(id, { title: 'late' }, actor), /ItemClosed/u)
    await assert.rejects(items.transition(id, 'working', actor), /ItemClosed/u)
    await assert.rejects(items.transition(id, 'working', { kind: 'human' }), /ItemClosed/u)
    await assert.rejects(items.edit(id, { title: 'late' }, { kind: 'system' }), /ItemClosed/u)
    return remove(id)
  }
  assert.equal(await items.reclaim(a.id), true)
  assert.equal(items.get(a.id), undefined)
  assert.ok(logs.some(l => l.event === 'item.reclaimed'))
})

test('summary finalizes made, respects edits and terminal status, never reclaims touched items', async t => {
  const { items, create, actor, logs, split } = await setup(t)
  const { id } = await create('p')
  await items.applySummary(id, split)
  assert.equal(items.get(id)?.titleSource, 'model')
  assert.equal(items.get(id)?.version, 2)
  assert.equal(items.detail(id)?.description, split.description)
  const [made, edited] = items.events(id)
  assert.equal(made?.data.title, split.title)
  assert.equal(edited?.actor.kind, 'system')
  assert.equal(edited?.kind, 'edited')
  assert.equal(await items.reclaim(id), false)
  const b = await create('b')
  await items.edit(b.id, { title: 'mine' }, actor)
  assert.equal(await items.reclaim(b.id), false)
  await items.applySummary(b.id, split)
  assert.equal(items.get(b.id)?.title, 'mine')
  assert.equal(items.get(b.id)?.titleSource, 'model')
  assert.equal(items.detail(b.id)?.description, split.description)
  assert.ok(logs.some(l => l.data.partial))
  await items.edit(b.id, { description: 'mine' }, actor)
  await items.applySummary(b.id, split)
  assert.equal(items.detail(b.id)?.description, 'mine')
  const c = await create('c')
  await items.transition(c.id, 'canceled', actor)
  const closed = items.detail(c.id)
  await items.applySummary(c.id, split)
  assert.equal(await items.reclaim(c.id), false)
  assert.deepEqual(items.detail(c.id), closed)
  assert.ok(logs.some(l => l.data.terminal))
})

test('host-only handoff link is unmailed, idempotent, and protects an open item from reclamation', async t => {
  const { create, items, actor } = await setup(t)
  const { id } = await create('p')
  const link = { type: 'handoff', ref: 'm', toBotId: 'b' } as const
  for (let i = 0; i < 2; i++) await items.link(id, link, { kind: 'bot', botId: 'other' })
  assert.deepEqual(items.get(id)?.links, [link])
  assert.equal(items.events(id).length, 2)
  assert.equal(items.events(id)[1]?.mail, null)
  assert.equal(await items.reclaim(id), false)
  await items.transition(id, 'done', actor)
  const m2 = { ...link, ref: 'm2' } as const
  await items.link(id, m2, actor)
  assert.deepEqual(items.get(id)?.links, [link, m2], 'done item still records outgoing handoff link (Scenario 2)')
  const { id: canceledId } = await create('p-canceled')
  await items.transition(canceledId, 'canceled', actor)
  await items.link(canceledId, { ...link, ref: 'm3' }, actor)
  assert.deepEqual(items.get(canceledId)?.links, [], 'canceled item skips handoff link')
})

test('retryable failure on reclaim update does not block concurrent bot edit during backoff', async t => {
  const { items, create, storage, actor } = await setup(t)
  const { id } = await create('p')
  const origUpdate = storage.items.update.bind(storage.items)
  const backoffEntered = Promise.withResolvers<void>()
  const allowRetry = Promise.withResolvers<void>()
  let failOnce = true
  let editing = false
  storage.items.update = async (targetId, fn) => {
    if (!editing && failOnce) {
      failOnce = false
      // Simulate speculative transform invocation before a retryable storage write failure.
      fn(storage.items.get(targetId)!)
      queueMicrotask(() => backoffEntered.resolve())
      throw new BotRoomsError('storageUnavailable', 'transient write error')
    }
    if (!editing) {
      await allowRetry.promise
      storage.items.update = origUpdate
    }
    return origUpdate(targetId, fn)
  }

  const reclaiming = items.reclaim(id)
  await backoffEntered.promise
  editing = true
  try {
    await items.edit(id, { title: 'concurrent' }, actor)
  } finally {
    editing = false
  }
  allowRetry.resolve()

  assert.equal(await reclaiming, false)
  assert.equal(items.get(id)?.title, 'concurrent')
  assert.equal(items.get(id)?.status, 'planned')
})
