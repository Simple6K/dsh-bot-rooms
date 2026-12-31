/**
 * Bot-scope tools over a fake Facade (design 3.4 contract rows): argument validation, the bound
 * `botId` / session identity that no argument can forge, and the failure semantics of each Facade
 * row mapped to model-readable text.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { createToolRegistrar, type ToolFailure } from '../../host/tools/index.ts'
import type { ToolDefinition, ToolRunContext } from '../../host/tools/define.ts'
import type { BotItem, Dispatch } from '../../shared/domain/types.ts'
import { createFakeFacade, captureScope, execOf, invoke, type Call, type Outcome, type Script } from './helpers.ts'

const BOT = 'bot-1'
const TOOL = (name: string): string => `bot-rooms_${name}`

const room = { id: 'room-1', name: 'Room', memberIds: [BOT, 'bot-2'], replyMode: 'mentions' as const, designatedBotId: undefined, defaultWorkingDir: undefined }
const otherRoom = { id: 'room-2', name: 'Other', memberIds: ['bot-2'], replyMode: 'mentions' as const, designatedBotId: undefined, defaultWorkingDir: undefined }
const delivered = {
  operationId: 'turn:p1:bot-1', roomId: 'room-1', botId: BOT, trigger: { kind: 'post' as const, roomId: 'room-1', postId: 'p1' }, state: 'delivered' as const,
  attempts: 1, context: '', contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 0,
}
const handoffTurn = { ...delivered, operationId: 'turn:mail:turn:p1:bot-2:bot-1', trigger: { kind: 'handoff' as const, roomId: 'room-1', mailId: 'turn:p1:bot-2:bot-1', fromPostId: 'p1' } }
const item: BotItem = { id: 'item-1', roomId: 'room-1', ownerId: BOT, title: 'Report', status: 'planned', titleSource: 'first-line', links: [], ask: undefined, version: 1 }
const dispatch = (id: string, state: Dispatch['state'] = 'running'): Dispatch => ({
  id, roomId: 'room-1', botId: BOT, itemId: undefined, repo: '/repo', task: 't', branch: `bot-rooms/${id}`, worktreePath: `/repo/wt/${id}`, baseCommit: 'abc',
  state, worker: { pid: undefined, sessionId: undefined }, progressPostId: 'post-w', startedAt: 0, settledAt: undefined, reason: undefined, followUpOf: undefined,
})

/** A bot with one delivered turn in `room-1`, one planned item it owns and one running dispatch. */
const base: Script = (call) => {
  switch (`${call.module}.${call.method}`) {
    case 'turns.list': return [delivered]
    case 'rooms.get': return call.args[0] === 'room-1' ? room : call.args[0] === 'room-2' ? otherRoom : undefined
    case 'rooms.list': return [room, otherRoom]
    case 'items.get': return call.args[0] === 'item-1' ? item : undefined
    case 'items.list': return [item]
    case 'items.detail': return { item, number: 7, description: 'desc', doneMeans: 'means', closedBy: undefined, events: [{ id: 'evt-1', kind: 'made', actor: { kind: 'human' }, data: { title: 'Report' }, at: 5, mail: null }] }
    case 'items.create': return Promise.resolve(item)
    case 'items.edit': return Promise.resolve({ ...item, version: 2 })
    case 'items.append': return Promise.resolve({ ...item, version: 2 })
    case 'items.transition': return Promise.resolve({ ...item, version: 2, status: call.args[1] })
    case 'items.ask': return Promise.resolve('post-q')
    case 'dispatch.get': return call.args[0] === 'disp-1' ? dispatch('disp-1') : { ...dispatch(String(call.args[0])), botId: 'bot-2' }
    case 'dispatch.list': return [dispatch('disp-1')]
    case 'dispatch.start': return Promise.resolve(dispatch('disp-2'))
    case 'bots.appendMemory': return Promise.resolve()
    default: return Promise.resolve()
  }
}

interface Rig {
  readonly calls: Call[]
  readonly definitions: Map<string, ToolDefinition>
  readonly logs: string[]
  call<T = unknown>(name: string, args: unknown, exec?: ToolRunContext): Promise<Outcome<T>>
  callsTo(module: string, method: string): Call[]
}

function rig(script: Script = base, binding: { readonly sessionId: string; readonly workerDispatchId: undefined; readonly roomId?: string | undefined; readonly turnOpIdOf?: (() => string | undefined) | undefined } = { sessionId: 'sess-1', workerDispatchId: undefined }): Rig {
  const fake = createFakeFacade(script)
  const logs: string[] = []
  const registrar = createToolRegistrar({ facade: fake.facade, log: (event) => { logs.push(event) }, now: () => 1_000 })
  const scope = captureScope()
  registrar.register(scope.scope, BOT, binding)
  const callsTo = (module: string, method: string): Call[] => fake.calls.filter((call) => call.module === module && call.method === method)
  return {
    calls: fake.calls, definitions: scope.definitions, logs, callsTo,
    call: (name, args, exec) => invoke(scope.definitions, name, args, exec),
  }
}

const failureText = (outcome: Outcome<unknown>): string => {
  assert.equal(outcome.ok, false)
  // Either the pipeline's argument check (dsh `ToolArgsError`) or the mapped Facade failure.
  assert.ok((outcome.error as ToolFailure).name === 'ToolFailure' || outcome.error.name === 'ToolArgsError', outcome.error.name)
  return outcome.error.message
}

describe('bot tools · memory_write (I13)', () => {
  it('appends through bots.appendMemory with the bound bot and an op key of session + call id; a bot_id argument is ignored', async () => {
    const r = rig()
    const outcome = await r.call<{ ok: boolean }>(TOOL('memory_write'), { delta: 'Prefers concise answers', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    assert.deepEqual(r.callsTo('bots', 'appendMemory')[0]?.args, [BOT, 'Prefers concise answers', 'memory:sess-1:call_1'])
    if (outcome.ok) assert.equal(outcome.value.ok, true)
    assert.ok(r.logs.includes('memory.write'))
  })

  it('an empty or over-long delta is refused before the queue (MemoryWriteFailed stays the queue-full signal)', async () => {
    const r = rig()
    assert.match(failureText(await r.call(TOOL('memory_write'), { delta: '   ' })), /non-empty/u)
    assert.match(failureText(await r.call(TOOL('memory_write'), { delta: 'x'.repeat(LIMITS.memoryDeltaMax + 1) })), /at most 4000/u)
    assert.match(failureText(await r.call(TOOL('memory_write'), { delta: 42 })), /INVALID_ARGS|invalid arguments/u)
    assert.equal(r.callsTo('bots', 'appendMemory').length, 0)
  })

  it('a full memory queue (MemoryWriteFailed) reads as instructions, and an aborted call ends as Aborted', async () => {
    const r = rig((call) => call.module === 'bots' ? Promise.reject(new BotRoomsError('MemoryWriteFailed', 'bot-1: memory queue full (16)')) : base(call))
    assert.match(failureText(await r.call(TOOL('memory_write'), { delta: 'note' })), /Writing memory failed.*try again later/u)
    const controller = new AbortController()
    controller.abort()
    assert.match(failureText(await r.call(TOOL('memory_write'), { delta: 'note' }, execOf({ delta: 'note' }, 'call_2', controller.signal))), /cancelled/u)
  })
})

describe('bot tools · progress_update', () => {
  it('appends a step to the only running dispatch of the bot; an explicit id must be the bot\'s own', async () => {
    const r = rig()
    const outcome = await r.call(TOOL('progress_update'), { step: 'step 2 of 4', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    assert.deepEqual(r.callsTo('dispatch', 'progress')[0]?.args, ['disp-1', { at: 1_000, text: 'step 2 of 4' }])
    const explicit = await rig().call(TOOL('progress_update'), { step: 'x', dispatch_id: 'disp-1' })
    assert.equal(explicit.ok, true)
    const foreign = await rig().call(TOOL('progress_update'), { step: 'x', dispatch_id: 'disp-9' })
    assert.match(failureText(foreign), /No dispatch of yours/u)
  })

  it('no running worker, several running workers and a finished dispatch each name the situation', async () => {
    const none = rig((call) => call.module === 'dispatch' && call.method === 'list' ? [dispatch('disp-1', 'succeeded')] : base(call))
    assert.match(failureText(await none.call(TOOL('progress_update'), { step: 'x' })), /no running worker/u)
    const two = rig((call) => call.module === 'dispatch' && call.method === 'list' ? [dispatch('disp-1'), dispatch('disp-2')] : base(call))
    assert.match(failureText(await two.call(TOOL('progress_update'), { step: 'x' })), /Several workers.*disp-1, disp-2/u)
    const finished = rig((call) => call.module === 'dispatch' && call.method === 'get' ? dispatch('disp-1', 'failed') : call.module === 'dispatch' && call.method === 'progress' ? Promise.reject(new BotRoomsError('AlreadyReported', 'disp-1 is failed')) : base(call))
    assert.match(failureText(await finished.call(TOOL('progress_update'), { step: 'x', dispatch_id: 'disp-1' })), /already reported/u)
  })
})

describe('bot tools · item_* (I6 / I7)', () => {
  it('only maintenance tools infer one delivered item, ambiguity lists every candidate', async () => {
    const one: Script = call => call.module === 'items' && call.method === 'list' ? [{ ...item, sourcePostId: 'p1' }] : base(call)
    const many: Script = call => call.module === 'items' && call.method === 'list'
      ? [{ ...item, sourcePostId: 'p1' }, { ...item, id: 'item-2', sourcePostId: 'p1' }] : base(call)
    for (const [name, args, action] of [
      ['item_set', { status: 'working' }, 'transition'], ['item_link', { type: 'file', ref: 'notes' }, 'edit'],
      ['item_done', {}, 'transition'], ['item_ask', { questions: [{ prompt: 'Q', options: [] }] }, 'ask'],
    ] as const) {
      const r = rig(one)
      assert.ok((await r.call(TOOL(name), args)).ok)
      assert.equal(r.callsTo('items', action)[0]?.args[0], 'item-1')
      for (const script of [base, many]) {
        const result = await rig(script).call(TOOL(name), args)
        assert.ok(!result.ok)
        assert.equal(result.error.code, 'ItemRequired')
        assert.match(result.error.message, script === many ? /item-1, item-2/u : /pass item_id/u)
      }
    }
    for (const name of ['item_show', 'item_comment']) {
      const result = await rig(one).call(TOOL(name), name === 'item_show' ? {} : { text: 'hi' })
      assert.ok(!result.ok)
      assert.equal(result.error.code, 'INVALID_ARGS')
    }
    const r = rig(one)
    await r.call(TOOL('dispatch'), { task: 'task' })
    assert.deepEqual(r.callsTo('dispatch', 'start')[0]?.args, [BOT, { roomId: room.id, itemId: item.id, task: 'task' }])
  })

  it('concurrent delivered turns in the same room resolve the fork item via turnOpIdOf for item_set and dispatch', async () => {
    const forkOpId = 'turn:p2:bot-1'
    const forkTurn = { ...delivered, operationId: forkOpId, trigger: { kind: 'post' as const, roomId: 'room-1', postId: 'p2' } }
    const item1: BotItem = { ...item, id: 'item-1', sourcePostId: 'p1' }
    const item2: BotItem = { ...item, id: 'item-2', sourcePostId: 'p2' }
    const concurrent: Script = (call) => {
      switch (`${call.module}.${call.method}`) {
        case 'turns.list': return [delivered, forkTurn]
        case 'turns.get': return call.args[0] === delivered.operationId ? delivered : call.args[0] === forkOpId ? forkTurn : undefined
        case 'items.list': return [item1, item2]
        case 'items.get': return call.args[0] === 'item-1' ? item1 : call.args[0] === 'item-2' ? item2 : undefined
        case 'items.transition': return Promise.resolve({ ...(call.args[0] === 'item-2' ? item2 : item1), version: 2, status: call.args[1] })
        default: return base(call)
      }
    }
    const unbound = rig(concurrent, { sessionId: 'sess-1', workerDispatchId: undefined, roomId: 'room-1' })
    const amb = await unbound.call(TOOL('item_set'), { status: 'working' })
    assert.equal(amb.ok, false)
    if (!amb.ok) assert.equal(amb.error.code, 'ItemRequired')
    const forkRig = rig(concurrent, { sessionId: 'sess-fork', workerDispatchId: undefined, roomId: 'room-1', turnOpIdOf: () => forkOpId })
    assert.equal((await forkRig.call(TOOL('item_set'), { status: 'working' })).ok, true)
    assert.equal(forkRig.callsTo('items', 'transition')[0]?.args[0], 'item-2')
    assert.equal((await forkRig.call(TOOL('dispatch'), { task: 'fork task' })).ok, true)
    assert.deepEqual(forkRig.callsTo('dispatch', 'start')[0]?.args, [BOT, { roomId: 'room-1', task: 'fork task', itemId: 'item-2' }])
  })

  it('item_add creates an item the bound bot owns in the room of its delivered turn; owner_bot_id is ignored', async () => {
    const r = rig()
    const outcome = await r.call(TOOL('item_add'), { title: 'Write the report', description: 'd', done_means: 'm', owner_bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    assert.deepEqual(r.callsTo('items', 'create')[0]?.args, [{ roomId: 'room-1', ownerBotId: BOT, title: 'Write the report', description: 'd', doneMeans: 'm', actor: { kind: 'bot', botId: BOT } }])
    if (outcome.ok) assert.deepEqual(outcome.value, { item_id: 'item-1', room_id: 'room-1', owner_id: BOT, title: 'Report', status: 'planned', version: 1 })
  })

  it('item_add resolves an explicit room only when the bot sits in it; without a turn it needs exactly one room', async () => {
    const r = rig()
    assert.equal((await r.call(TOOL('item_add'), { title: 't', room_id: 'room-2' })).ok, false)
    assert.match(failureText(await r.call(TOOL('item_add'), { title: 't', room_id: 'room-2' })), /not a member/u)
    assert.match(failureText(await r.call(TOOL('item_add'), { title: 't', room_id: 'room-x' })), /room does not exist/u)
    const noTurn = rig((call) => call.module === 'turns' && call.method === 'list' ? [] : call.module === 'rooms' && call.method === 'list' ? [room, { ...otherRoom, id: 'room-3', memberIds: [BOT] }] : base(call))
    assert.match(failureText(await noTurn.call(TOOL('item_add'), { title: 't' })), /Pass room_id/u)
    const nowhere = rig((call) => call.module === 'turns' && call.method === 'list' ? [] : call.module === 'rooms' && call.method === 'list' ? [otherRoom] : base(call))
    assert.match(failureText(await nowhere.call(TOOL('item_add'), { title: 't' })), /Pass room_id/u)

  it('design 003 N5: a scope bound to a room acts in that room — the bot delivering in two rooms at once needs no room_id and no guess', async () => {
    const thirdRoom = { ...room, id: 'room-3', name: 'Third', memberIds: [BOT] }
    const twoTurns = (call: Parameters<Script>[0]) => call.module === 'turns' && call.method === 'list'
      ? [delivered, { ...delivered, operationId: 'turn:p9:bot-1', roomId: 'room-3', trigger: { kind: 'post', roomId: 'room-3', postId: 'p9' } }]
      : call.module === 'rooms' && call.method === 'get' ? (call.args[0] === 'room-3' ? thirdRoom : base(call)) : call.module === 'rooms' && call.method === 'list' ? [room, otherRoom, thirdRoom] : base(call)
    // Without a bound room the two turns name none: the model has to pass room_id (the earlier rule still holds).
    const unbound = rig(twoTurns)
    assert.match(failureText(await unbound.call(TOOL('item_add'), { title: 't' })), /Pass room_id/u)
    // The scope of the bot's room-3 session lands in room 3.
    const bound = rig(twoTurns, { sessionId: 'sess-3', workerDispatchId: undefined, roomId: 'room-3' })
    assert.equal((await bound.call(TOOL('item_add'), { title: 't' })).ok, true)
    assert.deepEqual(bound.callsTo('items', 'create')[0]?.args[0], { roomId: 'room-3', ownerBotId: BOT, title: 't', actor: { kind: 'bot', botId: BOT } })
    // An explicit room_id still wins, and still has to be a room the bot sits in.
    assert.equal((await bound.call(TOOL('item_add'), { title: 't', room_id: 'room-1' })).ok, true)
    assert.equal((bound.callsTo('items', 'create')[1]?.args[0] as { roomId: string }).roomId, 'room-1')
    // A bound room the bot is no longer a member of is not used: the single delivered turn names the room instead.
    const left = rig((call) => call.module === 'rooms' && call.method === 'get' ? (call.args[0] === 'room-3' ? { ...thirdRoom, memberIds: ['bot-2'] } : base(call)) : base(call), { sessionId: 'sess-3', workerDispatchId: undefined, roomId: 'room-3' })
    assert.equal((await left.call(TOOL('item_add'), { title: 't' })).ok, true)
    assert.equal((left.callsTo('items', 'create')[0]?.args[0] as { roomId: string }).roomId, 'room-1')
  })
    const oneRoom = rig((call) => call.module === 'turns' && call.method === 'list' ? [] : call.module === 'rooms' && call.method === 'list' ? [room] : base(call))
    assert.equal((await oneRoom.call(TOOL('item_add'), { title: 't' })).ok, true)
    assert.equal(oneRoom.callsTo('items', 'create')[0]?.args[0] && (oneRoom.callsTo('items', 'create')[0]!.args[0] as { roomId: string }).roomId, 'room-1')
    assert.equal(r.callsTo('items', 'create').length, 0)
  })

  it('item_add validates the title before the Facade and maps a Facade refusal', async () => {
    const r = rig()
    assert.match(failureText(await r.call(TOOL('item_add'), { title: 'x'.repeat(LIMITS.itemTitleMax + 1) })), /title must be at most 200/u)
    assert.equal(r.callsTo('items', 'create').length, 0)
    const refused = rig((call) => call.module === 'items' && call.method === 'create' ? Promise.reject(new BotRoomsError('RoomNotFound', 'room-1')) : base(call))
    assert.match(failureText(await refused.call(TOOL('item_add'), { title: 't' })), /room does not exist/u)
  })

  it('item_add reuses the bound open auto-created item when the normalized title matches and still creates a new item for distinct sub-tasks', async () => {
    const placeholder: BotItem = { ...item, id: 'item-1', title: '@Ada 给 DSH 安装 DSH-Grind 插件', sourcePostId: 'p1', status: 'working' }
    const withAuto = (existing: BotItem): Script => (call) => {
      switch (`${call.module}.${call.method}`) {
        case 'bots.get': return { id: BOT, name: 'Ada' }
        case 'items.list': return [existing]
        case 'items.get': return call.args[0] === existing.id ? existing : undefined
        case 'items.edit': {
          const patch = call.args[1] as { title?: string }
          return Promise.resolve({ ...existing, ...(patch.title === undefined ? {} : { title: patch.title }), version: existing.version + 1 })
        }
        default: return base(call)
      }
    }
    // Matching the @Bot placeholder strips the mention, updates title/description via edit, and never calls create.
    const r1 = rig(withAuto(placeholder))
    const out1 = await r1.call<{ item_id: string; title: string; version: number }>(TOOL('item_add'), { title: '给 DSH 安装 DSH-Grind 插件', description: 'detail' })
    assert.equal(out1.ok, true)
    if (out1.ok) assert.deepEqual({ item_id: out1.value.item_id, title: out1.value.title, version: out1.value.version }, { item_id: 'item-1', title: '给 DSH 安装 DSH-Grind 插件', version: 2 })
    assert.equal(r1.callsTo('items', 'create').length, 0)
    assert.deepEqual(r1.callsTo('items', 'edit')[0]?.args, ['item-1', { title: '给 DSH 安装 DSH-Grind 插件', description: 'detail' }, { kind: 'bot', botId: BOT }])
    assert.ok(r1.logs.includes('item.addDeduped'))

    // Matching the already-summarized title with no extra fields reuses without calling edit or create.
    const summarized: BotItem = { ...placeholder, title: '给 DSH 安装 DSH-Grind 插件' }
    const r2 = rig(withAuto(summarized))
    const out2 = await r2.call<{ item_id: string }>(TOOL('item_add'), { title: '  给 DSH 安装 DSH-Grind 插件  ' })
    assert.equal(out2.ok, true)
    if (out2.ok) assert.equal(out2.value.item_id, 'item-1')
    assert.equal(r2.callsTo('items', 'create').length, 0)
    assert.equal(r2.callsTo('items', 'edit').length, 0)
    assert.ok(r2.logs.includes('item.addDeduped'))

    // Extra internal whitespace / casing difference still reuses #1 instead of creating #2.
    const r2b = rig(withAuto(summarized))
    assert.equal((await r2b.call(TOOL('item_add'), { title: '给 dsh  安装 dsh-grind 插件' })).ok, true)
    assert.equal(r2b.callsTo('items', 'create').length, 0)

    // Distinct sub-task title still creates a separate item.
    const r3 = rig(withAuto(summarized))
    assert.equal((await r3.call(TOOL('item_add'), { title: '另一个独立子任务' })).ok, true)
    assert.equal(r3.callsTo('items', 'create').length, 1)
    assert.equal(r3.logs.includes('item.addDeduped'), false)

    // Closed auto-created item is not reused.
    const r4 = rig(withAuto({ ...summarized, status: 'done' }))
    assert.equal((await r4.call(TOOL('item_add'), { title: '给 DSH 安装 DSH-Grind 插件' })).ok, true)
    assert.equal(r4.callsTo('items', 'create').length, 1)
  })

  it('item_add description warns against duplicating @-mentioned tasks when autoCreate is enabled and keeps the manual description when disabled', () => {
    const autoDef = rig().definitions.get(TOOL('item_add'))!
    assert.match(autoDef.description, /Do NOT call this for a task the human @-mentioned you about/u)
    const fake = createFakeFacade(base)
    const manualFacade = { ...fake.facade, items: new Proxy(fake.facade.items, { get: (target, prop, recv) => prop === 'autoCreate' ? false : Reflect.get(target, prop, recv) }) }
    const scope = captureScope()
    createToolRegistrar({ facade: manualFacade, log: () => undefined, now: () => 1_000 }).register(scope.scope, BOT, { sessionId: 'sess-m', workerDispatchId: undefined })
    const manualDef = scope.definitions.get(TOOL('item_add'))!
    assert.doesNotMatch(manualDef.description, /Do NOT call this for a task the human @-mentioned you about/u)
    assert.match(manualDef.description, /Use it for anything the human should be able to follow/u)
  })

  it('item_set edits fields, changes status, or both in that order; a bot actor is always the bound bot', async () => {
    const r = rig()
    assert.equal((await r.call(TOOL('item_set'), { item_id: 'item-1', title: 'New title' })).ok, true)
    assert.deepEqual(r.callsTo('items', 'edit')[0]?.args, ['item-1', { title: 'New title' }, { kind: 'bot', botId: BOT }])
    assert.equal(r.callsTo('items', 'transition').length, 0)
    const r2 = rig()
    assert.equal((await r2.call(TOOL('item_set'), { item_id: 'item-1', status: 'working', description: 'd2', note: 'starting' })).ok, true)
    assert.deepEqual(r2.calls.filter((call) => call.module === 'items').map((call) => call.method), ['get', 'edit', 'transition'])
    assert.deepEqual(r2.callsTo('items', 'edit')[0]?.args, ['item-1', { description: 'd2' }, { kind: 'bot', botId: BOT }])
    assert.deepEqual(r2.callsTo('items', 'transition')[0]?.args, ['item-1', 'working', { kind: 'bot', botId: BOT }, 'starting'])
  })

  it('item_set with nothing to change is refused; ItemClosed / NotOwner / ItemHasOpenWork are spelled out', async () => {
    const r = rig()
    assert.match(failureText(await r.call(TOOL('item_set'), { item_id: 'item-1' })), /at least one of/u)
    assert.equal(r.calls.length, 0)
    const closed = rig((call) => call.module === 'items' && call.method === 'transition' ? Promise.reject(new BotRoomsError('ItemClosed', 'item-1 canceled → working')) : base(call))
    assert.match(failureText(await closed.call(TOOL('item_set'), { item_id: 'item-1', status: 'working' })), /closed.*never one a human canceled/u)
    const notOwner = rig((call) => call.module === 'items' && call.method === 'edit' ? Promise.reject(new BotRoomsError('NotOwner', 'item-1')) : base(call))
    assert.match(failureText(await notOwner.call(TOOL('item_set'), { item_id: 'item-1', title: 'x' })), /Only the owner bot/u)
    const openWork = rig((call) => call.module === 'items' && call.method === 'transition' ? Promise.reject(new BotRoomsError('ItemHasOpenWork', 'dispatch:disp-1 (working)')) : base(call))
    assert.match(failureText(await openWork.call(TOOL('item_set'), { item_id: 'item-1', status: 'done' })), /open work \(dispatch:disp-1 \(working\)\)/u)
  })

  it('item_show returns the record view for a member of the item\'s room, and refuses outsiders', async () => {
    const r = rig()
    const outcome = await r.call<{ number: number; description: string; ask_state: string | null; events: unknown[] }>(TOOL('item_show'), { item_id: 'item-1' })
    assert.equal(outcome.ok, true)
    if (outcome.ok) {
      assert.equal(outcome.value.number, 7)
      assert.equal(outcome.value.description, 'desc')
      assert.equal(outcome.value.ask_state, null)
      assert.deepEqual(outcome.value.events, [{ id: 'evt-1', kind: 'made', actor: { kind: 'human' }, data: { title: 'Report' }, at: 5 }])
    }
    const outsider = rig((call) => call.module === 'items' && call.method === 'detail' ? { item: { ...item, roomId: 'room-2' }, number: 1, description: undefined, doneMeans: undefined, closedBy: undefined, events: [] } : base(call))
    assert.match(failureText(await outsider.call(TOOL('item_show'), { item_id: 'item-1' })), /not a member/u)
    const missing = rig((call) => call.module === 'items' && call.method === 'detail' ? undefined : base(call))
    assert.match(failureText(await missing.call(TOOL('item_show'), { item_id: 'item-1' })), /No work item/u)
  })

  it('item_list covers the rooms the bot sits in, or one room it names, filtered by status', async () => {
    const r = rig((call) => call.module === 'items' && call.method === 'list'
      ? (call.args[0] === 'room-1' ? [item, { ...item, id: 'item-2', status: 'done' }] : [])
      : base(call))
    const all = await r.call<{ items: { item_id: string; status: string }[] }>(TOOL('item_list'), {})
    assert.equal(all.ok, true)
    if (all.ok) assert.deepEqual(all.value.items.map((entry) => entry.item_id), ['item-1', 'item-2'])
    // Only rooms the bot is a member of are read: room-2 (bot-2 only) is never listed.
    assert.deepEqual(r.callsTo('items', 'list').map((call) => call.args[0]), ['room-1'])
    const planned = await r.call<{ items: unknown[] }>(TOOL('item_list'), { status: 'planned' })
    if (planned.ok) assert.equal(planned.value.items.length, 1)
    assert.match(failureText(await r.call(TOOL('item_list'), { room_id: 'room-2' })), /not a member/u)
  })

  it('item_link attaches a dispatch the bot started (state derived from the dispatch), a PR, a URL or a file', async () => {
    const r = rig((call) => call.module === 'dispatch' && call.method === 'get' ? dispatch('disp-1', 'succeeded') : base(call))
    assert.equal((await r.call(TOOL('item_link'), { item_id: 'item-1', type: 'dispatch', ref: 'disp-1' })).ok, true)
    assert.deepEqual(r.callsTo('items', 'edit')[0]?.args, ['item-1', { addLink: { type: 'dispatch', ref: 'disp-1', state: 'completed' } }, { kind: 'bot', botId: BOT }])
    const pr = rig()
    await pr.call(TOOL('item_link'), { item_id: 'item-1', type: 'pr', ref: 'owner/repo#12' })
    assert.deepEqual(pr.callsTo('items', 'edit')[0]?.args?.[1], { addLink: { type: 'pr', ref: 'owner/repo#12' } })
    // Another bot's dispatch is not confirmed: it reads as unknown.
    assert.match(failureText(await rig().call(TOOL('item_link'), { item_id: 'item-1', type: 'dispatch', ref: 'disp-9' })), /No dispatch of yours/u)
    assert.match(failureText(await rig().call(TOOL('item_link'), { item_id: 'item-1', type: 'automation', ref: 'x' })), /invalid arguments/u)
  })

  it('item_comment appends a commented event that wakes nobody; item_done transitions to done with its note', async () => {
    const r = rig()
    assert.equal((await r.call(TOOL('item_comment'), { item_id: 'item-1', text: 'Found the cause' })).ok, true)
    assert.deepEqual(r.callsTo('items', 'append')[0]?.args, ['item-1', { kind: 'commented', data: { text: 'Found the cause' }, mail: false }, { kind: 'bot', botId: BOT }])
    assert.match(failureText(await r.call(TOOL('item_comment'), { item_id: 'item-1', text: 'x'.repeat(LIMITS.itemTextMax + 1) })), /text must be at most 8000/u)
    const d = rig()
    assert.equal((await d.call(TOOL('item_done'), { item_id: 'item-1', note: 'shipped' })).ok, true)
    assert.deepEqual(d.callsTo('items', 'transition')[0]?.args, ['item-1', 'done', { kind: 'bot', botId: BOT }, 'shipped'])
    const guard = rig((call) => call.module === 'items' && call.method === 'transition' ? Promise.reject(new BotRoomsError('ItemHasOpenWork', 'dispatch:disp-1 (working)')) : base(call))
    assert.match(failureText(await guard.call(TOOL('item_done'), { item_id: 'item-1' })), /still has open work/u)
  })

  it('item_ask normalizes the questions and returns the question-card post id; Facade refusals are mapped', async () => {
    const r = rig()
    const outcome = await r.call<{ question_post_id: string }>(TOOL('item_ask'), { item_id: 'item-1', questions: [{ prompt: 'Which?', options: ['a', 'b'], recommended: 1 }, { prompt: 'Why?', options: [], multi: true }] })
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.equal(outcome.value.question_post_id, 'post-q')
    assert.deepEqual(r.callsTo('items', 'ask')[0]?.args, [
      'item-1',
      [{ prompt: 'Which?', options: ['a', 'b'], multi: undefined, recommended: 1 }, { prompt: 'Why?', options: [], multi: true, recommended: undefined }],
      { kind: 'bot', botId: BOT },
    ])
    const bad = rig((call) => call.module === 'items' && call.method === 'ask' ? Promise.reject(new BotRoomsError('invalidRequest', 'questions: 6 > 5')) : base(call))
    assert.match(failureText(await bad.call(TOOL('item_ask'), { item_id: 'item-1', questions: [{ prompt: 'q', options: [] }] })), /invalidRequest: questions: 6 > 5/u)
    const closed = rig((call) => call.module === 'items' && call.method === 'ask' ? Promise.reject(new BotRoomsError('ItemClosed', 'item-1 is done')) : base(call))
    assert.match(failureText(await closed.call(TOOL('item_ask'), { item_id: 'item-1', questions: [{ prompt: 'q', options: [] }] })), /closed/u)
  })
})

describe('bot tools · handoff_reply (C13)', () => {
  it('answers the hand-off of the delivered turn when no id is given; the caller is the bound bot', async () => {
    const r = rig((call) => call.module === 'turns' && call.method === 'list' ? [handoffTurn] : base(call))
    const outcome = await r.call(TOOL('handoff_reply'), { accept: false, reason: 'too busy', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    assert.deepEqual(r.callsTo('handoff', 'reply')[0]?.args, [BOT, 'turn:p1:bot-2:bot-1', false, 'too busy'])
    if (outcome.ok) assert.deepEqual(outcome.value, { ok: true, handoff_id: 'turn:p1:bot-2:bot-1', accept: false })
  })

  it('an explicit id is used; without any pending hand-off the model is told to pass one', async () => {
    const r = rig()
    assert.equal((await r.call(TOOL('handoff_reply'), { accept: true, handoff_id: 'mail-9' })).ok, true)
    assert.deepEqual(r.callsTo('handoff', 'reply')[0]?.args, [BOT, 'mail-9', true, undefined])
    assert.match(failureText(await r.call(TOOL('handoff_reply'), { accept: true })), /no hand-off to answer; pass handoff_id/u)
  })

  it('design 011 §4.2 ⑦: two delivered hand-off turns (a trunk and a fork) → AmbiguousPendingHandoff names both mails and nothing is answered; an explicit handoff_id goes through', async () => {
    const forked = { ...handoffTurn, operationId: 'turn:mail:turn:p1:bot-3:bot-1', trigger: { kind: 'handoff' as const, roomId: 'room-1', mailId: 'turn:p1:bot-3:bot-1', fromPostId: 'p1' } }
    const r = rig((call) => call.module === 'turns' && call.method === 'list' ? [handoffTurn, forked] : base(call))
    const failure = await r.call(TOOL('handoff_reply'), { accept: true })
    assert.equal(failure.ok, false)
    if (!failure.ok) assert.equal((failure.error as ToolFailure).code, 'AmbiguousPendingHandoff')
    assert.match(failureText(failure), /pass handoff_id: turn:p1:bot-2:bot-1, turn:p1:bot-3:bot-1/u)
    assert.equal(r.callsTo('handoff', 'reply').length, 0, 'nothing was answered for the model')
    assert.equal((await r.call(TOOL('handoff_reply'), { accept: true, handoff_id: 'turn:p1:bot-3:bot-1' })).ok, true)
  })

  it('NotAddressee and AlreadyAnswered are model-readable; the same decline twice is idempotent at the Facade', async () => {
    const notAddressee = rig((call) => call.module === 'handoff' ? Promise.reject(new BotRoomsError('NotAddressee', 'bot-1 → mail-9')) : base(call))
    assert.match(failureText(await notAddressee.call(TOOL('handoff_reply'), { accept: true, handoff_id: 'mail-9' })), /addressed to another bot/u)
    const answered = rig((call) => call.module === 'handoff' ? Promise.reject(new BotRoomsError('AlreadyAnswered', 'mail-9')) : base(call))
    assert.match(failureText(await answered.call(TOOL('handoff_reply'), { accept: true, handoff_id: 'mail-9' })), /already answered/u)
  })
})

describe('bot tools · dispatch', () => {
  it('starts a dispatch for the bound bot in the turn\'s room; repo is optional and item_id must be the bot\'s own item in that room', async () => {
    const r = rig()
    const outcome = await r.call(TOOL('dispatch'), { task: 'Fix the footer', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    assert.deepEqual(r.callsTo('dispatch', 'start')[0]?.args, [BOT, { roomId: 'room-1', task: 'Fix the footer' }])
    const linked = rig()
    await linked.call(TOOL('dispatch'), { task: 't', repo: '/repo', item_id: 'item-1' })
    assert.deepEqual(linked.callsTo('dispatch', 'start')[0]?.args, [BOT, { roomId: 'room-1', repo: '/repo', task: 't', itemId: 'item-1' }])
    const foreignItem = rig((call) => call.module === 'items' && call.method === 'get' ? { ...item, ownerId: 'bot-2' } : base(call))
    assert.match(failureText(await foreignItem.call(TOOL('dispatch'), { task: 't', item_id: 'item-1' })), /Only the owner bot/u)
    const otherRoomItem = rig((call) => call.module === 'items' && call.method === 'get' ? { ...item, roomId: 'room-2' } : base(call))
    assert.match(failureText(await otherRoomItem.call(TOOL('dispatch'), { task: 't', item_id: 'item-1' })), /another room/u)
    assert.equal(otherRoomItem.callsTo('dispatch', 'start').length, 0)
  })

  it('maps NotYourRepo / TooManyWorkers / NoDefaultWorkingDir / WorktreeFailed / BackendUnavailable and unexpected throws', async () => {
    const refuse = async (code: BotRoomsError['code'], detail: string, args: Record<string, unknown>, pattern: RegExp): Promise<void> => {
      const r = rig((call) => call.module === 'dispatch' && call.method === 'start' ? Promise.reject(new BotRoomsError(code, detail)) : base(call))
      assert.match(failureText(await r.call(TOOL('dispatch'), { task: 't', ...args })), pattern)
    }
    await refuse('NotYourRepo', '/repo', { repo: '/repo' }, /room's working directory or inside it, or one of your working directories/u)
    await refuse('TooManyWorkers', 'bot-1 >= 3', {}, /Too many workers.*bot-1 >= 3/u)
    await refuse('NoDefaultWorkingDir', 'room-1', {}, /No repo was given/u)
    await refuse('WorktreeFailed', 'fatal: branch exists', {}, /git worktree failed: fatal: branch exists/u)
    await refuse('BackendUnavailable', "agent kind 'cli-acp' cannot run workers", {}, /cannot run workers/u)
    const boom = rig((call) => call.module === 'dispatch' && call.method === 'start' ? Promise.reject(new Error('boom')) : base(call))
    assert.match(failureText(await boom.call(TOOL('dispatch'), { task: 't' })), /unexpected failure: boom/u)
    // Not swallowed: the unexpected throw is logged and still reaches the model.
    assert.ok(boom.logs.includes('tools.failed'))
  })
})

describe('bot tools · dispatch_follow_up (design 010 S3, R2)', () => {
  /** Round 2 of `disp-1`: what `facade.dispatch.followUp` answers (the round and the mode that ran); `dispatch.get` walks the chain for the round. */
  const round2: Dispatch = { ...dispatch('disp-2'), followUpOf: 'disp-1' }
  const opened = (mode: 'resume' | 'fresh') => ({ dispatch: round2, mode })
  const lineage: Script = (call) => {
    switch (`${call.module}.${call.method}`) {
      case 'dispatch.followUp': return Promise.resolve(opened('fresh'))
      case 'dispatch.get': return call.args[0] === 'disp-2' ? round2 : base(call)
      default: return base(call)
    }
  }

  it('opens the next round of the bot\'s own lineage through the Facade with the chosen mode and answers dispatch_id / round / branch / mode; a bot_id argument is ignored', async () => {
    const r = rig(lineage)
    const outcome = await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'also fix the docs', mode: 'fresh', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.deepEqual(outcome.value, { ok: true, dispatch_id: 'disp-2', round: 2, branch: 'bot-rooms/disp-2', mode: 'fresh' })
    assert.deepEqual(r.callsTo('dispatch', 'followUp')[0]?.args, [BOT, { dispatchId: 'disp-1', revision: 'also fix the docs', mode: 'fresh' }])
    assert.equal(r.callsTo('dispatch', 'start').length, 0, 'a follow-up is never a new dispatch')
    // The answer's mode is the one that ran (分歧十三): a resume that could not be restored comes back as fresh, never as resume.
    const resumed = rig((call) => call.module === 'dispatch' && call.method === 'followUp' ? Promise.resolve(opened('resume')) : lineage(call))
    const answer = await resumed.call<{ mode: string }>(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'go on', mode: 'resume' })
    assert.equal(answer.ok && answer.value.mode, 'resume')
    assert.deepEqual(resumed.callsTo('dispatch', 'followUp')[0]?.args, [BOT, { dispatchId: 'disp-1', revision: 'go on', mode: 'resume' }])
    const fellBack = rig((call) => call.module === 'dispatch' && call.method === 'followUp' ? Promise.resolve(opened('fresh')) : lineage(call))
    const fallback = await fellBack.call<{ mode: string }>(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'go on', mode: 'resume' })
    assert.equal(fallback.ok && fallback.value.mode, 'fresh', 'the bot learns that no resume happened')
    // The round is derived from the stored chain: a dispatch without `followUpOf` is round 1.
    const first = rig((call) => call.module === 'dispatch' && call.method === 'followUp' ? Promise.resolve({ dispatch: dispatch('disp-2'), mode: 'fresh' as const }) : base(call))
    const roundOne = await first.call<{ round: number }>(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-9', revision: 'r', mode: 'fresh' })
    assert.equal(roundOne.ok && roundOne.value.round, 1)
  })

  it('the description tells the bot when to resume and when to open fresh, and that the answer\'s mode reports a fallback', () => {
    const definition = rig().definitions.get(TOOL('dispatch_follow_up'))
    assert.ok(definition !== undefined)
    assert.match(definition.description, /resume = the previous round's agent session is resumed/u)
    assert.match(definition.description, /fresh = a new session that gets only a pointer/u)
    assert.match(definition.description, /answer's mode is the one that ran/u)
    assert.deepEqual(definition.parameters.properties?.mode?.enum, ['resume', 'fresh'], 'the mode is an enum parameter')
    assert.ok(definition.parameters.required?.includes('mode'), 'and a required one')
  })

  it('a blank or over-long revision is InvalidArguments before the Facade; dispatch_id, revision and mode are all required, and the mode is enumerated', async () => {
    const r = rig(lineage)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: '   ', mode: 'fresh' })), /revision must be a non-empty string/u)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'x'.repeat(LIMITS.itemTextMax + 1), mode: 'fresh' })), /revision must be at most 8000/u)
    assert.equal(r.callsTo('dispatch', 'followUp').length, 0)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', mode: 'fresh' })), /invalid arguments.*"revision"/u)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { revision: 'r', mode: 'fresh' })), /invalid arguments.*"dispatch_id"/u)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'r' })), /invalid arguments.*"mode"/u)
    assert.match(failureText(await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'r', mode: 'new' })), /"mode" must be one of/u)
    assert.equal(r.callsTo('dispatch', 'followUp').length, 0, 'a missing or unknown mode never reaches the Facade (no running tip is cancelled for it)')
  })

  it('another bot\'s dispatch, a lineage at its round limit, an unknown or non-tip dispatch are the Facade\'s refusals spelled out', async () => {
    const refuse = async (code: BotRoomsError['code'], detail: string, pattern: RegExp): Promise<void> => {
      const r = rig((call) => call.module === 'dispatch' && call.method === 'followUp' ? Promise.reject(new BotRoomsError(code, detail)) : lineage(call))
      const failure = await r.call(TOOL('dispatch_follow_up'), { dispatch_id: 'disp-1', revision: 'r', mode: 'fresh' })
      if (!failure.ok) assert.equal((failure.error as ToolFailure).code, code)
      assert.match(failureText(failure), pattern)
    }
    // The sentence names the dispatch too: the code is shared with the item tools, but this refusal is about a dispatch.
    await refuse('NotOwner', 'disp-9', /Only the owner bot may change that work item or follow up that dispatch/u)
    await refuse('FollowUpLimit', 'this task already has 5 rounds (limit 5); start a new task', /round limit.*start a new task.*bot-rooms_dispatch/u)
    await refuse('UnknownDispatch', 'disp-9', /No dispatch of yours/u)
    await refuse('invalidRequest', 'disp-1 is not the latest round of its task; revise disp-2 instead', /invalidRequest: .*not the latest round.*disp-2/u)
    await refuse('WorktreeFailed', "round 1's worktree /w is gone; start a new task", /git worktree failed: .*start a new task/u)
  })
})

describe('bot tools · identity', () => {
  it('no bot tool declares a bot, owner, actor or session parameter: identity cannot be passed in', () => {
    const r = rig()
    const forbidden = /bot_?id|owner|actor|session|scope/iu
    for (const tool of r.definitions.values()) {
      for (const key of Object.keys(tool.parameters.properties ?? {})) {
        assert.equal(forbidden.test(key), false, `${tool.name} must not take ${key}`)
      }
    }
  })
  it('the Facade sees the bound bot everywhere an actor or owner is required', async () => {
    const r = rig()
    await r.call(TOOL('item_add'), { title: 't' })
    await r.call(TOOL('item_set'), { item_id: 'item-1', status: 'working' })
    await r.call(TOOL('item_comment'), { item_id: 'item-1', text: 'c' })
    await r.call(TOOL('item_done'), { item_id: 'item-1' })
    // edit / transition / append take the actor as their last argument; create nests it in its input.
    const actors = r.calls.filter((call) => call.module === 'items' && call.method !== 'create')
      .flatMap((call) => call.args.filter((arg) => typeof arg === 'object' && arg !== null && 'kind' in arg && 'botId' in arg))
    assert.ok(actors.length >= 3)
    for (const actor of actors) assert.deepEqual(actor, { kind: 'bot', botId: BOT })
    const created = r.callsTo('items', 'create')[0]?.args[0] as { ownerBotId: string; actor: { kind: string; botId: string } }
    assert.equal(created.ownerBotId, BOT)
    assert.deepEqual(created.actor, { kind: 'bot', botId: BOT })
  })
})
