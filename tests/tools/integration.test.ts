/**
 * The tools over the real composition root (`tests/helpers/app-harness.ts`): what the dsh-agent
 * adapter does at agent setup — `app.tools.register(scope, botId, binding)` — is replayed with a
 * capturing scope, and the scripted backend calls the registered tools from inside its turn.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HANDOFF_REPLY_TOOL } from '../../shared/domain/index.ts'
import { TOOL_NAMES } from '../../host/tools/names.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'
import { captureScope, invoke, type Outcome } from './helpers.ts'

async function roomWith(h: Awaited<ReturnType<typeof createAppHarness>>, names: string[]) {
  const { facade, tools } = h.app()
  const bots = []
  for (const name of names) bots.push(await facade.bots.create({ name }))
  const room = await facade.rooms.create({ name: 'tools', memberIds: bots.map((bot) => bot.id), replyMode: 'mentions' })
  const scopes = new Map<string, ReturnType<typeof captureScope>>()
  for (const bot of bots) {
    const scope = captureScope()
    tools.register(scope.scope, bot.id, { sessionId: `sess-${bot.id}`, workerDispatchId: undefined })
    scopes.set(bot.id, scope)
  }
  return { facade, bots, room, scopes }
}

const valueOf = <T>(outcome: Outcome<T>): T => {
  assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error.message)
  if (outcome.ok) return outcome.value
  throw new Error('unreachable')
}

describe('tools over the real app', () => {
  it('a bot adds its own item and writes memory from inside its turn; the room comes from the delivered turn', async () => {
    const h = await createAppHarness()
    try {
      const { facade, bots, room, scopes } = await roomWith(h, ['Alice'])
      const alice = bots[0]!
      h.backend.script = async (botId) => {
        const scope = scopes.get(botId)!
        const added = valueOf(await invoke<{ item_id: string; room_id: string }>(scope.definitions, TOOL_NAMES.itemAdd, { title: 'Write the report' }))
        const set = valueOf(await invoke<{ status: string }>(scope.definitions, TOOL_NAMES.itemSet, { item_id: added.item_id, status: 'working' }))
        const memory = valueOf(await invoke<{ ok: boolean }>(scope.definitions, TOOL_NAMES.memoryWrite, { delta: 'Prefers bullet lists' }))
        return `item ${added.item_id} in ${added.room_id} → ${set.status}; memory ${String(memory.ok)}`
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please track this', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done', 'turn done')
      const all = facade.items.list(room.id)
      assert.equal(all.filter(item => item.sourcePostId !== undefined).length, 1)
      const items = all.filter(item => item.sourcePostId === undefined)
      assert.equal(items.length, 1)
      assert.equal(items[0]!.ownerId, alice.id)
      assert.equal(items[0]!.roomId, room.id)
      assert.equal(items[0]!.status, 'working')
      // The bot's own writes owe no wake (ADR-8): no second turn was reserved.
      assert.equal(facade.turns.list(room.id).length, 1)
      const events = facade.items.events(items[0]!.id)
      assert.deepEqual(events.map((event) => [event.kind, event.actor.kind, event.mail]), [['made', 'bot', null], ['status', 'bot', null]])
      assert.match(await facade.bots.readMemory(alice.id), /Prefers bullet lists/u)
    } finally {
      await h.cleanup()
    }
  })

  it('calling item_add with the same normalized title as the @-assigned auto-item reuses #1 instead of creating #2', async () => {
    const h = await createAppHarness()
    try {
      const { facade, bots, room, scopes } = await roomWith(h, ['Alice'])
      const alice = bots[0]!
      let returnedId = ''
      h.backend.script = async (botId) => {
        const scope = scopes.get(botId)!
        const added = valueOf(await invoke<{ item_id: string; title: string }>(scope.definitions, TOOL_NAMES.itemAdd, { title: '给 DSH 安装 DSH-Grind 插件', description: 'install plugin' }))
        returnedId = added.item_id
        valueOf(await invoke(scope.definitions, TOOL_NAMES.itemSet, { item_id: added.item_id, status: 'working' }))
        valueOf(await invoke(scope.definitions, TOOL_NAMES.itemDone, { item_id: added.item_id, note: 'installed' }))
        return 'installed'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice 给 DSH 安装 DSH-Grind 插件', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done', 'turn done')
      const all = facade.items.list(room.id)
      assert.equal(all.length, 1, 'no duplicate #2 item created')
      assert.equal(all[0]!.id, returnedId)
      assert.equal(all[0]!.ownerId, alice.id)
      assert.equal(all[0]!.sourcePostId, posted.post.id)
      assert.equal(all[0]!.title, '给 DSH 安装 DSH-Grind 插件')
      assert.equal(all[0]!.status, 'done')
      assert.equal(facade.items.detail(all[0]!.id)?.description, 'install plugin')
    } finally {
      await h.cleanup()
    }
  })

  it('the hand-off target answers through the tool: the body names the tool and the mail id, the decline flows back', async () => {
    const h = await createAppHarness()
    try {
      const { facade, bots, room, scopes } = await roomWith(h, ['Alice', 'Bob'])
      const [alice, bob] = bots as [typeof bots[0], typeof bots[0]]
      h.backend.script = async (botId, input) => {
        if (botId === alice.id) return input.trigger.kind === 'handoff_result' ? 'fine, I will do it myself' : 'please @Bob take this'
        if (input.trigger.kind !== 'handoff') return 'bob here'
        // The woken bot answers without passing an id: it is resolved from its delivered hand-off turn.
        const outcome = await invoke(scopes.get(bob.id)!.definitions, TOOL_NAMES.handoffReply, { accept: false, reason: 'too busy' })
        assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.error.message)
        return 'declined, sorry'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.some((turn) => turn.botId === alice.id && turn.trigger.kind === 'handoff_result' && turn.state === 'done'), 'handoff_result turn done')
      const bobInput = h.backend.deliveries.find((delivery) => delivery.botId === bob.id)!.input
      // The mail id is `<source turn operationId>:<target bot>` (S1-D17), i.e. derived from the original post.
      const mailId = (bobInput.trigger as { mailId: string }).mailId
      assert.equal(mailId, `turn:${posted.post.id}:${alice.id}:${bob.id}`)
      assert.ok(bobInput.body.includes(`${HANDOFF_REPLY_TOOL}(handoff_id=${JSON.stringify(mailId)}, accept=true)`))
      const resultInput = h.backend.deliveries.find((delivery) => delivery.input.trigger.kind === 'handoff_result')!.input
      assert.ok(resultInput.body.includes('Bob declined the hand-off'))
      assert.ok(resultInput.body.includes('too busy'))
      // Answered once: the opposite answer is refused by the Facade and reads as such.
      const again = await invoke(scopes.get(bob.id)!.definitions, TOOL_NAMES.handoffReply, { accept: true, handoff_id: mailId })
      assert.equal(again.ok, false)
      if (!again.ok) assert.match(again.error.message, /already answered/u)
      void room
    } finally {
      await h.cleanup()
    }
  })
})
