/**
 * Final host review (2026-12-11) for host/api: F22's dedup also covers a command that arrives again
 * while its first execution is still running (the `commands` table is only written on completion;
 * without the in-flight half a double-click landed two posts).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, disposeAll, type AppHarness } from '../helpers/app-harness.ts'

describe('final review · host/api (F22 in flight)', () => {
  it('the same commandId dispatched twice while the first run is still executing runs once and answers the same result', async () => {
    const h: AppHarness = await createAppHarness()
    try {
      const app = h.app()
      const bus = new EventBus()
      const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch })
      const bot = await app.facade.bots.create({ name: 'Alice' })
      // The first SOUL write waits on a gate, so the import command stays in flight across both dispatches.
      const original = app.storage.home.writeSoul.bind(app.storage.home)
      let writes = 0
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      app.storage.home.writeSoul = async (botId: string, soul: string) => {
        writes += 1
        if (writes === 1) await gate
        return original(botId, soul)
      }
      const command = { commandId: commandId(), type: 'bot.import' as const, botId: bot.id, soul: 'You are Alice.' }
      const first = service.dispatch(command)
      const second = service.dispatch(command)
      await new Promise((resolve) => { setTimeout(resolve, 20) })
      release()
      const [a, b] = await Promise.all([first, second])
      assert.deepEqual(a, { type: 'void' })
      assert.deepEqual(b, a)
      assert.equal(writes, 1, 'the command ran once')
      assert.equal(app.storage.commands.lookup(command.commandId).hit, true)
      // A different commandId is a different command.
      await service.dispatch({ ...command, commandId: commandId() })
      assert.equal(writes, 2)
    } finally {
      await h.cleanup()
    }
  })

  it('a command that throws while in flight is not recorded and a retry with the same id runs again', async () => {
    const h: AppHarness = await createAppHarness()
    try {
      const app = h.app()
      const bus = new EventBus()
      const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch })
      const command = { commandId: commandId(), type: 'room.post' as const, roomId: 'room_missing', text: 'hi' }
      await assert.rejects(service.dispatch(command), /RoomNotFound/u)
      assert.equal(app.storage.commands.lookup(command.commandId).hit, false)
      await assert.rejects(service.dispatch(command), /RoomNotFound/u)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
