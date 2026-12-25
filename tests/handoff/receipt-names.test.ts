/**
 * #31: a receipt names the two bots as the hand-off mail recorded them at commit time. The asker's row can be gone by
 * the time the target's turn ends (`bot.remove` deletes the row first), and the receipt used to fall back to the id
 * (「已通知 bot_xxx…」). The mail is an immutable fact, so its names outrank the `bots` table; a row written before
 * the field has none and falls back to the table, then the id, as before.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mailKey } from '../../host/handoff/index.ts'
import { TurnFailed, type TurnInput } from '../../host/ports.ts'
import type { TurnRecord } from '../../host/storage/records.ts'
import { commandId, createAppHarness, waitFor, type ReplyScript } from '../helpers/app-harness.ts'
import { chain, handoffOf, noticeOf, roomWith } from './receipt-helpers.ts'

describe('#31 receipt names come from the mail', () => {
  it('the asker removed while the target still runs: the failure post\'s receipt names Alice, not her id (absent)', async () => {
    const h = await createAppHarness()
    try {
    const { facade } = h.app()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const c = await chain(h, (_botId, input) => (input.trigger.kind === 'handoff' ? gate.then(() => { throw new Error('boom-target') }) : 'ok'), false)
    await facade.rooms.removeMember(c.roomId, c.alice)
    await facade.bots.remove(c.alice)
    release()
    const notice = await noticeOf(h, c.roomId, handoffOf(h, c).operationId)
    assert.deepEqual(notice?.kind === 'turn-failed' ? notice.receipt : undefined, { botName: 'Alice', targetName: 'Bob', state: 'absent' })
    } finally { await h.cleanup() }
  })

  it('the target removed after its turn failed but before the receipt is queued: targetGone with the target\'s name from the mail', async () => {
    const h = await createAppHarness()
    try {
    const { facade, storage } = h.app()
    const { bots, roomId } = await roomWith(h, 'Cara', 'Dan')
    const [cara, dan] = bots as [string, string]
    h.backend.script = ((botId, input) => (botId === cara ? (input.trigger.kind === 'post' ? '@Dan please' : 'ok') : Promise.reject(new TurnFailed('boom-target')))) as ReplyScript
    // Hold the executor's settlement write of the failed turn: the record still reads `delivered` while Dan's row goes.
    const table = storage.turns
    const realUpdate = table.update.bind(table)
    const gate = Promise.withResolvers<void>()
    let armed = true
    table.update = (async (key: string, fn: (current: TurnRecord) => TurnRecord) => {
      // Dan's turn key names his bot id; the asker's `markHanded` also updates a delivered record and must not be held.
      if (armed && key.includes(dan) && table.get(key)?.state === 'delivered') { armed = false; await gate.promise }
      return realUpdate(key, fn)
    }) as typeof table.update
    await facade.rooms.post({ roomId, authorId: 'human', text: '@Cara please', commandId: commandId() })
    await waitFor(() => armed, (still) => !still, 'the settlement held')
    await facade.rooms.removeMember(roomId, dan)
    await facade.bots.remove(dan)
    gate.resolve()
    const target = (await waitFor(() => facade.turns.list(roomId).find((turn) => turn.botId === dan && turn.trigger.kind === 'handoff'), (turn) => turn !== undefined, 'Dan woken'))!
    const notice = await noticeOf(h, roomId, target.operationId)
    assert.deepEqual(notice?.kind === 'turn-failed' ? notice.receipt : undefined, { botName: 'Cara', targetName: 'Dan', state: 'targetGone' })
    // #31 (verifier finding): the asker's own turn body names the target too, not the id.
    const caraTurn = facade.turns.list(roomId).find((turn) => turn.botId === cara && turn.trigger.kind === 'handoff_failed')
    assert.ok(caraTurn !== undefined, 'Cara got her receipt turn')
    const delivered = (await waitFor(() => h.backend.deliveries.find((delivery) => delivery.input.operationId === caraTurn.operationId), (d) => d !== undefined, 'Cara\'s receipt turn delivered'))!
    assert.ok(!delivered.input.body.includes(dan), 'the body does not show the target\'s id')
    assert.match(delivered.input.body, /Dan/u, 'the body names the target')
    } finally { await h.cleanup() }
  })

  it('a declined hand-off: the asker removed before the target\'s turn ends → the declined receipt still names Alice; the mail and infoOf carry both names', async () => {
    const h = await createAppHarness()
    try {
    const { facade, storage, handoff } = h.app()
    const { bots, roomId } = await roomWith(h, 'Eve', 'Fay')
    const [eve, fay] = bots as [string, string]
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    h.backend.script = (async (botId: string, input: TurnInput) => {
      if (botId === eve) return input.trigger.kind === 'post' ? '@Fay please' : 'ok'
      const mailId = (input.trigger as { readonly mailId: string }).mailId
      // Eve's row goes while Fay still holds the floor: the result mail then inherits her name from the mail it answers.
      await gate
      await handoff.reply(fay, mailId, false, 'no time')
      throw new TurnFailed('boom-target')
    }) as ReplyScript
    await facade.rooms.post({ roomId, authorId: 'human', text: '@Eve please', commandId: commandId() })
    const target = (await waitFor(() => facade.turns.list(roomId).find((turn) => turn.botId === fay && turn.trigger.kind === 'handoff'), (turn) => turn?.state === 'delivered', 'Fay woken'))!
    const mailId = (target.trigger as { readonly mailId: string }).mailId
    assert.deepEqual((({ fromName, toName }) => ({ fromName, toName }))(storage.mails.get(mailKey(mailId))!), { fromName: 'Eve', toName: 'Fay' }, 'the mail carries both names at commit')
    assert.deepEqual([handoff.infoOf(mailId)!.fromName, handoff.infoOf(mailId)!.toName], ['Eve', 'Fay'])
    await facade.rooms.removeMember(roomId, eve)
    await facade.bots.remove(eve)
    release()
    // Fay declines inside her turn; the result mail is what the receipt's `declined` reads.
    const result = (await waitFor(() => storage.mails.get(mailKey(`${mailId}:result`)), (row) => row !== undefined, 'the result mail'))!
    assert.deepEqual((({ fromName, toName }) => ({ fromName, toName }))(result), { fromName: 'Fay', toName: 'Eve' }, 'the result mail too: the asker\'s name inherited from the answered mail, her row being gone')
    const notice = await noticeOf(h, roomId, target.operationId)
    assert.deepEqual(notice?.kind === 'turn-failed' || notice?.kind === 'turn-cancelled' ? notice.receipt : notice, { botName: 'Eve', targetName: 'Fay', state: 'declined' })
    } finally { await h.cleanup() }
  })
})
