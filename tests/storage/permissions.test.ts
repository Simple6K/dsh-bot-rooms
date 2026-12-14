/**
 * Permission settings in storage (ADR-3): the bot record's optional `permission` and the room record's optional
 * `memberPermissions` are additive — a record written before they existed reads back byte for byte, with no
 * default and no version bump; a stored member setting keeps its `settings`; a round trip through the real
 * tables survives a restart; the read-side mappings carry both to the domain model.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { effectivePermission } from '../../shared/domain/permissions.ts'
import {
  BotRecordSchema, MemberPermissionRecordSchema, PermissionSettingsRecordSchema, RoomRecordSchema, toBot, toRoom,
} from '../../host/storage/records.ts'
import { cleanupHomes, createHarness } from './helpers/harness.ts'

test.after(async () => { await cleanupHomes() })

const oldBot = { id: 'b0', name: 'Ada', avatarColor: '#123456', homeDir: '/tmp/home/b0', workingDirs: [] as string[], agent: { kind: 'dsh-agent' as const }, paused: false }
const oldRoom = { id: 'r1', name: 'Room', memberIds: ['b0'], replyMode: 'mentions' as const }

test('an old bot record and an old room record parse byte for byte: no `permission` / `memberPermissions` key appears, in the record and in the domain model', () => {
  assert.deepEqual(BotRecordSchema.parse(oldBot), oldBot)
  assert.equal('permission' in toBot(BotRecordSchema.parse(oldBot)), false)
  assert.deepEqual(RoomRecordSchema.parse(oldRoom), oldRoom)
  assert.equal('memberPermissions' in toRoom(RoomRecordSchema.parse(oldRoom)), false)
})

const permission = { mode: 'bypassPermissions' as const, allow: ['Bash(git:*)', 'Edit', 'Edit'] }
const botWithSetting = { ...oldBot, agent: { kind: 'ccb-dev' as const, command: 'ccb-dev', args: [] }, permission }

test('a setting persists as written (no dedup, no default) and maps to the domain; a malformed one does not parse', () => {
  const record = botWithSetting
  assert.deepEqual(BotRecordSchema.parse(record), record, 'the stored rule list is read as written')
  assert.deepEqual(toBot(BotRecordSchema.parse(record)).permission, permission)
  for (const bad of [{ mode: 'yolo' }, { allow: 'Edit' }, { allow: [''] }, { mode: 'plan', allow: [1] }]) {
    assert.equal(PermissionSettingsRecordSchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
  assert.equal(PermissionSettingsRecordSchema.safeParse({}).success, true, 'shape only: the host never writes an empty setting, and the domain rule reads one as "not set"')
  assert.equal(PermissionSettingsRecordSchema.safeParse({ allow: ['not a rule'] }).success, true, 'the record checks shape only: a rule tightened on the wire later never makes a stored table unreadable')
})

test('the member tri-state in storage: `settings` survives the read (the variant order matters with stripping objects), `inherit` is required', () => {
  const settings = { inherit: false as const, settings: { mode: 'plan' as const, allow: ['Read'] } }
  assert.deepEqual(MemberPermissionRecordSchema.parse(settings), settings, 'the bare { inherit: false } variant must not match first and drop the settings')
  assert.deepEqual(MemberPermissionRecordSchema.parse({ inherit: false }), { inherit: false })
  assert.deepEqual(MemberPermissionRecordSchema.parse({ inherit: true }), { inherit: true })
  assert.equal(MemberPermissionRecordSchema.safeParse({ inherit: 'no' }).success, false)
  assert.equal(MemberPermissionRecordSchema.safeParse({}).success, false)
  assert.equal(MemberPermissionRecordSchema.safeParse({ inherit: false, settings: {} }).success, true, 'shape only, like the bot level; the domain rule reads an empty setting as "not set"')
  const room = { ...oldRoom, memberPermissions: { b0: settings, b7: { inherit: false as const } } }
  assert.deepEqual(RoomRecordSchema.parse(room), room)
  assert.equal(RoomRecordSchema.safeParse({ ...oldRoom, memberPermissions: { b0: { inherit: false, settings: { mode: 'yolo' } } } }).success, false)
  const domain = toRoom(RoomRecordSchema.parse(room))
  assert.deepEqual(domain.memberPermissions, { b0: settings, b7: { inherit: false } })
  // The three-level rule reads what storage hands back.
  assert.deepEqual(effectivePermission(toBot(BotRecordSchema.parse(oldBot)), { permission: domain.memberPermissions?.b0 }), { kind: 'settings', mode: 'plan', allow: ['Read'] })
  assert.deepEqual(effectivePermission(toBot(BotRecordSchema.parse(botWithSetting)), { permission: domain.memberPermissions?.b7 }), { kind: 'none' })
})

test('a round trip through the real tables survives a restart, and a cleared setting leaves no key behind', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  await h.open()
  const storage = await h.restart()
  await storage.bots.create('b1', { ...oldBot, id: 'b1', name: 'One', permission: { mode: 'auto', allow: ['Write', 'Edit'] } })
  await storage.bots.create('b2', { ...oldBot, id: 'b2', name: 'Two' })
  await storage.rooms.create('r1', { ...oldRoom, memberIds: ['b1', 'b2'], memberPermissions: { b1: { inherit: false } } })
  const after = await h.restart()
  assert.deepEqual(after.bots.get('b1')?.permission, { mode: 'auto', allow: ['Write', 'Edit'] })
  assert.equal('permission' in (after.bots.get('b2') ?? {}), false)
  assert.deepEqual(after.rooms.get('r1')?.memberPermissions, { b1: { inherit: false } })
  // The writer's own shape: the key leaves when nothing explicit is left.
  await after.bots.update('b1', (current) => { const { permission: _dropped, ...rest } = current; return rest })
  assert.equal('permission' in (after.bots.get('b1') ?? {}), false)
})
