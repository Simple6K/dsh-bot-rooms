import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { TaskSummaryModel } from '../../host/items/summary.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

type Run = TaskSummaryModel['run']
const answer = (text: string, finish = 'stop') => ({ text, finish })
const split: Run = async ({ bots }) => answer(JSON.stringify(bots.map(({ name, botId }) =>
  ({ botId, title: 'task ' + name, description: 'for ' + name, isTask: true }))))

async function setup(t: TestContext, run?: Run, itemsAutoCreate = true) {
  const h = await createAppHarness({ summary: run && { run }, itemsAutoCreate })
  t.after(() => h.cleanup())
  const { facade, items } = h.app()
  const a = await facade.bots.create({ name: 'Ada' })
  const b = await facade.bots.create({ name: 'Bob' })
  await facade.bots.writeSoul(a.id, 'role\n\nprivate')
  const room = await facade.rooms.create({ name: 'tasks', memberIds: [a.id,b.id], replyMode: 'all' })
  const post = (text = '@Ada @Bob do this') => facade.rooms.post({ roomId: room.id, authorId: 'human', text, commandId: commandId() })
  const event = (name: string, reason?: string) => waitFor(() => h.logs.some(l => l.event === 'item.' + name &&
    (!reason || l.data.reason === reason)), Boolean, name, 11_000)
  return { h, post, items, event, a, b, facade }
}

test('one gated call, per-bot titles, no double wakes, first-line visible before model completion', async t => {
  const gate = Promise.withResolvers<void>()
  let calls = 0
  const { h, post, items } = await setup(t, async (input, signal) => {
    calls++
    assert.equal(input.bots.find(b => b.name === 'Ada')?.soul, 'role')
    assert.ok(Buffer.byteLength(input.text) <= 4096)
    await gate.promise
    return split(input, signal)
  })
  const counts: number[] = []
  h.backend.openHook = () => { counts.push(items.list().length) }
  const { post: p } = await post('\n@Ada @Bob\n' + '文'.repeat(1500))
  await waitFor(() => h.backend.deliveries.length, n => n === 2)
  assert.deepEqual(counts, [2,2])
  assert.equal(h.app().turns.pendingCount(), 0)
  for (const row of items.list()) {
    assert.equal(row.sourcePostId, p.id)
    assert.equal(row.title, '@Ada @Bob')
    assert.equal(items.events(row.id)[0]?.mail, null)
    for (const d of h.backend.deliveries) assert.ok(!JSON.stringify(d.input).includes(row.id))
  }
  const duplicate = items.summarize(p.id)
  gate.resolve()
  await duplicate
  assert.ok(h.logs.some(l => l.event === 'item.summarySkipped' && l.data.reason === 'alreadyRun'))
  await waitFor(() => items.list(), rows => rows.length === 2 && rows.every(r => r.titleSource === 'model' && r.status === 'done'))
  assert.equal(calls, 1)
  assert.deepEqual(items.list().map(r => r.title).sort(), ['task Ada','task Bob'])
  for (const row of items.list()) {
    assert.ok(items.detail(row.id)?.description?.startsWith('for '))
    assert.equal(items.events(row.id)[1]?.actor.kind, 'system')
  }
})

test('a failed summary write leaves its placeholder and does not block the next owner', async t => {
  const gate = Promise.withResolvers<void>()
  const { h, post, items, event } = await setup(t, async (...args) => { await gate.promise; return split(...args) })
  await post()
  await waitFor(() => items.list(), rows => rows.every(r => r.status === 'working'))
  const table = h.app().storage.items
  const update = table.update.bind(table)
  table.update = async () => { table.update = update; throw new Error('write failed') }
  gate.resolve()
  await event('summaryFailed', 'write')
  await event('summaryApplied')
  await waitFor(() => items.list(), rows => rows.every(r => r.status === 'done'))
  assert.deepEqual(items.list().map(r => r.titleSource).sort(), ['first-line', 'model'])
})

test('non-task is removed independently and cancellation wins over a delayed model', async t => {
  const gate = Promise.withResolvers<void>()
  const { h, post, items, event, a, facade } = await setup(t, async ({ bots }) => {
    await gate.promise
    return answer(JSON.stringify(bots.map(b => ({ botId: b.botId, isTask: b.name === 'Ada', title: 'new', description: 'd' }))))
  })
  await post()
  await waitFor(() => facade.turns.list(), rows => rows.every(turn => turn.handoffEvaluated))
  const ada = items.list().find(row => row.ownerId === a.id)!
  await items.transition(ada.id, 'canceled', { kind: 'human' })
  gate.resolve()
  await event('reclaimed')
  await waitFor(() => h.logs.some(l => l.data.terminal), Boolean)
  assert.deepEqual(items.list().map(r => [r.status,r.title]), [['canceled',ada.title]])
})

for (const [reason, run] of Object.entries<Run | undefined>({
  unavailable: undefined, notJson: async () => answer('bad'), finish: async () => answer('[]','length'),
  unknownBot: async () => answer('[{"botId":"x","isTask":false}]'), timeout: () => new Promise(() => {}),
})) test('summary keeps both placeholders on ' + reason, async t => {
  const { post, items, event } = await setup(t, run)
  await post()
  await event(run ? 'summaryFailed' : 'summarySkipped', reason)
  assert.deepEqual(items.list().map(r => r.titleSource), ['first-line','first-line'])
})

test('implicit, paused and disabled deliveries create no items or model calls', async t => {
  let calls = 0
  const run: Run = async () => { calls++; return answer('[]') }
  const { post, items, facade, a } = await setup(t, run)
  await post('hello')
  await waitFor(() => facade.turns.list(), rows => rows.every(r => r.handoffEvaluated))
  await facade.bots.update(a.id, { paused: true })
  await post('@Ada hi')
  assert.equal(items.list().length, 0)
  const off = await setup(t, run, false)
  await off.post()
  await waitFor(() => off.facade.turns.list(), rows => rows.every(r => r.handoffEvaluated))
  assert.equal(off.items.list().length, 0)
  assert.equal(calls, 0)
})

test('one failed write never blocks the other bot or reservation, failed reservation rolls back without summary', async t => {
  let calls = 0
  const { h, items, post, event } = await setup(t, async (...args) => { calls++; return split(...args) })
  const create = items.create
  items.create = async () => { items.create = create; throw new Error('full') }
  assert.equal((await post()).turns.length, 2)
  await event('placeholderFailed')
  await event('summaryApplied')
  assert.equal(items.list().length, 1)
  h.app().turns.reserve = async () => { throw new Error('reserve failed') }
  await assert.rejects(post(), /reserve failed/u)
  await event('placeholderReclaimed')
  assert.equal(items.list().length, 1)
  assert.equal(calls, 1)
})

test('restart sees pre-probe delivered turns but excludes finished and implicit posts', async t => {
  const { h, post, items, facade } = await setup(t)
  await post('@Ada done')
  await waitFor(() => facade.turns.list(), list => list.every(x => x.state === 'done'))
  h.backend.script = () => new Promise(() => {})
  const { post: p } = await post()
  await waitFor(() => facade.turns.list().filter(x => x.state === 'delivered').length, n => n === 2)
  await post('implicit audience')
  for (const row of items.list()) await h.app().storage.items.delete(row.id)
  await h.restart()
  assert.deepEqual(h.app().items.list().map(r => r.sourcePostId), [p.id, p.id])
  assert.ok(h.logs.some(l => l.event === 'item.recovered' && l.data.n === 2))
})
