/**
 * #1 (user's choice A): the exact body a turn was delivered with is kept on the turn record — written with the
 * `delivered` mark, read back through the `turn` resource. 「查看发送内容」 shows what the bot was sent.
 */
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

describe('#1 the sent body stays on the turn record', () => {
  let h: AppHarness | undefined
  after(async () => { await h?.cleanup() })

  it('a delivered turn records the body it was sent; the turn resource carries it; a retried attempt keeps its own', async () => {
    const harness = await createAppHarness()
    h = harness
    const app = harness.app()
    const { facade } = app
    const bot = await facade.bots.create({ name: 'Wren' })
    const room = await facade.rooms.create({ name: 'sent-body-room', memberIds: [bot.id], replyMode: 'mentions' })
    const bodies: string[] = []
    harness.backend.script = async (_botId, input) => { bodies.push(input.body); return 'sure' }
    const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Wren the codeword is pineapple', commandId: commandId() })
    const operationId = posted.turns[0]!.operationId
    await waitFor(() => facade.turns.get(operationId)?.state, (state) => state === 'done', 'the turn done')
    const stored = app.turns.recordOf(operationId)?.body
    assert.equal(stored, bodies[0], 'the record holds exactly what the adapter was given')
    assert.match(stored!, /sent-body-room/u, 'the room rules are in it')
    assert.match(stored!, /the codeword is pineapple/u, 'the human message is in it')
    const service = createApiService({ app, atSeq: () => 0, epoch: () => 'e' })
    const page = await service.resource({ kind: 'turn', id: operationId })
    assert.ok(page !== undefined && page.kind === 'turn')
    assert.equal(page.turn.body, bodies[0])
    assert.match(page.turn.body ?? '', /pineapple/u)

    // A failed attempt retried: the record keeps the retry's body (what was last sent).
    harness.backend.script = async () => { throw new Error('boom') }
    const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Wren again', commandId: commandId() })
    const failedId = second.turns[0]!.operationId
    await waitFor(() => facade.turns.get(failedId)?.state, (state) => state === 'failed', 'failed')
    const failedBody = app.turns.recordOf(failedId)?.body
    assert.match(failedBody ?? '', /@Wren again/u, 'the failed attempt recorded its body too')
    harness.backend.script = async (_botId, input) => { bodies.push(input.body); return 'retried' }
    await facade.turns.retry(failedId)
    await waitFor(() => facade.turns.get(failedId)?.state, (state) => state === 'done', 'the retry done')
    assert.equal(bodies.length, 2, 'the first turn, then the retry (the failed attempt\'s script threw before recording)')
    assert.equal(app.turns.recordOf(failedId)?.body, bodies[1], 'the record holds the retry\'s body — the last attempt that was delivered')
    assert.notEqual(app.turns.recordOf(failedId)?.body, failedBody, 'the retry built its own body (the catch-up moved on), and it replaced the failed attempt\'s')
  })

  it('a turn that never reached the adapter has no body (reserved → cancelled); a record from before the field maps to no key', async () => {
    const harness = await createAppHarness()
    h = harness
    const app = harness.app()
    const { facade } = app
    const bot = await facade.bots.create({ name: 'Yara' })
    const room = await facade.rooms.create({ name: 'sent-body-room-2', memberIds: [bot.id], replyMode: 'mentions' })
    const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Yara hi', commandId: commandId() })
    const operationId = posted.turns[0]!.operationId
    await facade.turns.cancel(operationId)
    await waitFor(() => facade.turns.get(operationId)?.state, (state) => state === 'cancelled', 'cancelled')
    assert.equal(app.turns.recordOf(operationId)?.body, undefined, 'nothing was sent, nothing is kept')
    const service = createApiService({ app, atSeq: () => 0, epoch: () => 'e' })
    const page = await service.resource({ kind: 'turn', id: operationId })
    assert.ok(page !== undefined && page.kind === 'turn')
    assert.equal('body' in page.turn, false, 'the DTO carries no body key for a turn without one')
  })
})
