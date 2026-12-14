/**
 * `effectivePermission`: the three-level rule — the room's setting for the member bot, else the bot's own, else
 * nothing is sent. Pure; the host hands in what it stored.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { effectivePermission, normalizePermissionSettings } from '../../shared/domain/permissions.ts'
import type { Bot, MemberPermission } from '../../shared/domain/types.ts'

const bot = (permission?: Bot['permission']): Pick<Bot, 'permission'> => ({ ...(permission === undefined ? {} : { permission }) })
const member = (permission?: MemberPermission) => ({ ...(permission === undefined ? {} : { permission }) })
const BOT = { mode: 'acceptEdits' as const, allow: ['Edit', 'Write'] }
const ROOM = { mode: 'plan' as const, allow: ['Read'] }

test('nothing configured anywhere → none (the default; nothing is sent, the agent runs on its own local configuration)', () => {
  assert.deepEqual(effectivePermission(bot()), { kind: 'none' })
  assert.deepEqual(effectivePermission(bot(), member()), { kind: 'none' })
  assert.deepEqual(effectivePermission(bot(), member({ inherit: true })), { kind: 'none' })
  assert.deepEqual(effectivePermission({}), { kind: 'none' })
})

test('only the bot is set → the bot\'s; the room inherits → still the bot\'s', () => {
  assert.deepEqual(effectivePermission(bot(BOT)), { kind: 'settings', mode: 'acceptEdits', allow: ['Edit', 'Write'] })
  assert.deepEqual(effectivePermission(bot(BOT), member()), { kind: 'settings', mode: 'acceptEdits', allow: ['Edit', 'Write'] })
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: true })), { kind: 'settings', mode: 'acceptEdits', allow: ['Edit', 'Write'] })
})

test('the room is set for this member → the room\'s, replacing (not merging with) the bot\'s', () => {
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: false, settings: ROOM })), { kind: 'settings', mode: 'plan', allow: ['Read'] })
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: false, settings: { mode: 'auto' } })), { kind: 'settings', mode: 'auto', allow: undefined }, 'no rule list in the room setting → the bot\'s list is not merged in')
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: false, settings: { allow: ['Bash(git:*)'] } })), { kind: 'settings', mode: undefined, allow: ['Bash(git:*)'] }, 'no mode in the room setting → the bot\'s mode is not merged in')
})

test('the room says "send nothing" → none, even when the bot is set', () => {
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: false })), { kind: 'none' })
  assert.deepEqual(effectivePermission(bot(), member({ inherit: false })), { kind: 'none' })
})

test('normalization: an empty setting is "not set" at every level; a partial one keeps only what it names', () => {
  assert.equal(normalizePermissionSettings(undefined), undefined)
  assert.equal(normalizePermissionSettings({}), undefined)
  assert.equal(normalizePermissionSettings({ allow: [] }), undefined)
  assert.deepEqual(normalizePermissionSettings({ mode: 'default' }), { mode: 'default' }, '"default" is an explicit mode (it can override a wider bot setting)')
  assert.deepEqual(normalizePermissionSettings({ mode: 'plan', allow: [] }), { mode: 'plan' })
  assert.deepEqual(normalizePermissionSettings({ allow: ['Edit', 'Edit', 'Write'] }), { allow: ['Edit', 'Write'] })
  // bot `{}` → none; room `{ inherit:false, settings:{} }` → none (the wire refuses it, a stored record may still hold it).
  assert.deepEqual(effectivePermission(bot({})), { kind: 'none' })
  assert.deepEqual(effectivePermission(bot({ mode: undefined, allow: [] })), { kind: 'none' })
  assert.deepEqual(effectivePermission(bot(BOT), member({ inherit: false, settings: { allow: [] } })), { kind: 'none' })
  // An empty bot setting does not stop the room level from being consulted, and an inheriting room falls through it to none.
  assert.deepEqual(effectivePermission(bot({}), member({ inherit: false, settings: ROOM })), { kind: 'settings', mode: 'plan', allow: ['Read'] })
  assert.deepEqual(effectivePermission(bot({}), member({ inherit: true })), { kind: 'none' })
})

test('the result owns its list: a later change to the stored rule list does not reach a result already handed out', () => {
  const allow = ['Edit']
  const result = effectivePermission(bot({ allow }))
  allow.push('Write')
  assert.deepEqual(result, { kind: 'settings', mode: undefined, allow: ['Edit'] })
})
