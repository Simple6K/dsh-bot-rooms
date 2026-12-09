/**
 * A1.5 / task "启动时域 unknown-state": opening the domain through `ctx.storageDomain`, the
 * `isStorageUsable()` signal on open failure, close, and a backend `unknown-state` quarantine.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { isStorageUsable, openStorage, storageUnavailableReason } from '../../host/storage/index.ts'
import { cleanupHomes, createHarness } from './helpers/harness.ts'
import { StorageError } from './helpers/fake-domain.ts'

test.after(async () => { await cleanupHomes() })

test('opens the domain through the facility and reports usable until closed', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  assert.equal(storage.domainName, 'dsh_bot_rooms')
  assert.equal(storage.usable, true)
  assert.equal(isStorageUsable(), true)
  assert.equal(storageUnavailableReason(), undefined)
  assert.equal(storage.home.dir('b1'), join(h.home, 'data', 'dsh-bot-rooms', 'bots', 'b1'))
  await storage.close()
  assert.equal(isStorageUsable(), false)
  assert.match(storageUnavailableReason() ?? '', /closed/)
})

test('a missing storageDomain service is reported as unusable, not thrown', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const opened = await openStorage({ storageDomain: undefined })
  assert.equal(opened.ok, false)
  assert.equal(opened.code, 'form-not-mounted')
  assert.equal(isStorageUsable(), false)
  assert.match(storageUnavailableReason() ?? '', /storageDomain/)
})

test('a stored record that fails its schema makes the open fail with invalid-record and the domain stays unusable', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.rooms.create('r1', { id: 'r1', name: 'Room', memberIds: [], replyMode: 'mentions' })
  await storage.close()
  // Corrupt the persisted document the way a half-edited file would be.
  await writeFile(join(h.home, 'storages', 'dsh_bot_rooms', 'rooms', 'r1.json'), JSON.stringify({ value: { id: 'r1', name: 42 } }))
  const reopened = await openStorage({ storageDomain: h.facility })
  assert.equal(reopened.ok, false)
  assert.equal(reopened.code, 'invalid-record')
  assert.equal(isStorageUsable(), false)
  assert.match(reopened.reason, /r1/)
  // Repairing the file makes the next open succeed again.
  await writeFile(join(h.home, 'storages', 'dsh_bot_rooms', 'rooms', 'r1.json'), JSON.stringify({ value: { id: 'r1', name: 'Room', memberIds: [], replyMode: 'mentions' } }))
  const repaired = await openStorage({ storageDomain: h.facility })
  assert.equal(repaired.ok, true)
  assert.equal(isStorageUsable(), true)
  await repaired.storage.close()
})

test('a backend unknown-state failure quarantines the domain: storageUnavailable on write and on every later read', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  const domain = h.domains.at(-1)!
  domain.failNext = new StorageError('unknown-state', 'json unit: rename failed and state is unknown')
  await assert.rejects(storage.bots.create('b1', {
    id: 'b1', name: 'Ada', avatarColor: '#000', homeDir: '/x', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false,
  }), (error: unknown) => error instanceof BotRoomsError && error.code === 'storageUnavailable')
  assert.equal(storage.usable, false)
  assert.equal(isStorageUsable(), false)
  assert.match(storageUnavailableReason() ?? '', /unknown-state/)
  assert.throws(() => storage.bots.get('b1'), (error: unknown) => error instanceof BotRoomsError && error.code === 'storageUnavailable')
  await assert.rejects(storage.bots.create('b2', {
    id: 'b2', name: 'Bob', avatarColor: '#000', homeDir: '/x', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false,
  }), (error: unknown) => error instanceof BotRoomsError && error.code === 'storageUnavailable')
})

test('a storage root that does not exist yet is created on the first write (materialization defers)', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  await mkdir(h.home, { recursive: true })
  const storage = await h.open()
  assert.equal(storage.bots.size, 0)
  await storage.bots.create('b1', {
    id: 'b1', name: 'Ada', avatarColor: '#000', homeDir: '/x', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false,
  })
  const after = await h.restart()
  assert.equal(after.bots.size, 1)
})
