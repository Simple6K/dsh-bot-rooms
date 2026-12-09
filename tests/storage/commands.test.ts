/**
 * F22: the `commands` dedup log. A hit returns the first result — also after a restart (the test
 * the task names); only successful results are recorded; eviction by age (24 h) and count (1000).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { cleanupHomes, createHarness } from './helpers/harness.ts'

test.after(async () => { await cleanupHomes() })

test('a commandId is deduplicated across a restart and returns the first result', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  let storage = await h.open()
  assert.deepEqual(storage.commands.lookup('cmd-00000001'), { hit: false })
  await storage.commands.record('cmd-00000001', { type: 'void' })
  assert.deepEqual(storage.commands.lookup('cmd-00000001'), { hit: true, result: { type: 'void' } })
  // A second record of the same id is refused: the first result is the one that counts.
  await assert.rejects(
    storage.commands.record('cmd-00000001', { type: 'void' }),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'InternalError',
  )
  storage = await h.restart()
  assert.deepEqual(storage.commands.lookup('cmd-00000001'), { hit: true, result: { type: 'void' } })
  assert.deepEqual(storage.commands.lookup('cmd-00000002'), { hit: false })
})

test('evicts entries older than 24 h and keeps the newest 1000', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  let now = 1_000_000
  const storage = await h.openWith({ now: () => now })
  await storage.commands.record('stale', 'old')
  now += LIMITS.commandsEvictMs + 1
  assert.equal(storage.commands.size(), 1)
  await storage.commands.record('fresh', 'new')
  assert.deepEqual(storage.commands.lookup('stale'), { hit: false }, 'the 24 h entry went on the record that followed')
  assert.deepEqual(storage.commands.lookup('fresh'), { hit: true, result: 'new' })
  for (let i = 0; i < LIMITS.commandsEvictCount; i += 1) {
    now += 1
    await storage.commands.record(`cmd-${String(i).padStart(5, '0')}`, i)
  }
  assert.equal(storage.commands.size(), LIMITS.commandsEvictCount)
  assert.deepEqual(storage.commands.lookup('fresh'), { hit: false }, 'oldest beyond 1000 evicted')
  assert.deepEqual(storage.commands.lookup('cmd-00000'), { hit: true, result: 0 })
  assert.deepEqual(storage.commands.lookup(`cmd-${String(LIMITS.commandsEvictCount - 1).padStart(5, '0')}`), { hit: true, result: LIMITS.commandsEvictCount - 1 })
  assert.equal(await storage.commands.evict(), 0, 'nothing left to evict')
})
