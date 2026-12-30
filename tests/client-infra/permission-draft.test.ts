/**
 * `client/panel/permissionDraft`: the permission setting as the forms edit it (bot editor, member row) maps
 * to the wire and back — product rule: nothing set by default = nothing sent; an emptied draft is a clear;
 * the per-line check names the offending row and the wire schema stays the authority. The member tri-state
 * (inherit / send nothing / room setting) round-trips, and the 「生效」 line follows `effectivePermission`
 * (room replaces bot, 「不下发」 beats both). Every key the two forms render exists in both locales.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AGENT_PERMISSION_MODES, PERMISSION_SETTINGS_KINDS, WORKER_CARD_STATES } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { AgentPermissionSettingsSchema } from '../../shared/protocol/permission.ts'
import {
  allowRulesOf, EMPTY_PERMISSION_DRAFT, isPermissionMode, MEMBER_PERMISSION_CHOICES, memberChoiceOf, memberPermissionOf, permissionAppliesTo, permissionDraftOf,
  permissionSettingsOf, permissionSource, permissionSourceLine, samePermissionSettings,
} from '../../client/panel/permissionDraft.ts'
import { DICTIONARY, type BotRoomsTranslate } from '../../client/locale.ts'

const t: BotRoomsTranslate = (key, params) => (params === undefined ? key : `${key}:${Object.entries(params).map(([name, value]) => `${name}=${String(value)}`).join(',')}`)

test('an unset setting is the empty draft and maps to no wire value — nothing is sent, the default state', () => {
  assert.deepEqual(permissionDraftOf(undefined), EMPTY_PERMISSION_DRAFT)
  assert.deepEqual(permissionSettingsOf(EMPTY_PERMISSION_DRAFT), { ok: true, settings: undefined })
  // A setting that holds nothing reads as unset at every level (the host refuses `{}`).
  assert.deepEqual(permissionSettingsOf({ mode: undefined, allowText: '\n  \n' }), { ok: true, settings: undefined })
  assert.deepEqual(permissionDraftOf({ mode: 'default' }), { mode: 'default', allowText: '' })
})

test('a draft round-trips through the wire schema: mode and / or rules, one rule per line, trimmed and de-duplicated', () => {
  const draft = { mode: 'acceptEdits' as const, allowText: '  Edit \nBash(git:*)\n\nEdit\n' }
  const result = permissionSettingsOf(draft)
  assert.ok(result.ok)
  assert.deepEqual(result.settings, { mode: 'acceptEdits', allow: ['Edit', 'Bash(git:*)'] })
  assert.deepEqual(permissionDraftOf(result.settings), { mode: 'acceptEdits', allowText: 'Edit\nBash(git:*)' })
  const rulesOnly = permissionSettingsOf({ mode: undefined, allowText: 'Read(//srv/**)\nmcp__x__y' })
  assert.ok(rulesOnly.ok)
  assert.deepEqual(rulesOnly.settings, { allow: ['Read(//srv/**)', 'mcp__x__y'] }, 'no `mode` key when the mode is unset')
  // Whatever passes here is what `bot.update` accepts: one schema both sides read.
  assert.ok(AgentPermissionSettingsSchema.safeParse(rulesOnly.ok ? rulesOnly.settings : {}).success)
  assert.deepEqual(allowRulesOf('a\n\n b \n'), ['a', 'b'])
})

test('a bad rule names its line (the textarea\'s, blanks counted); too many rules name the cap; a known mode is the only one accepted', () => {
  assert.deepEqual(permissionSettingsOf({ mode: undefined, allowText: 'Edit\nBash(git:*)\n--dangerously-skip-permissions' }), { ok: false, reason: 'rule', line: 3 })
  assert.deepEqual(permissionSettingsOf({ mode: undefined, allowText: 'Bash(git:' }), { ok: false, reason: 'rule', line: 1 }, 'an unbalanced parenthesis could not be sent as one argv element')
  const tooMany = Array.from({ length: LIMITS.permissionAllowMax + 1 }, (_, at) => `Tool${String(at)}`)
  assert.deepEqual(permissionSettingsOf({ mode: undefined, allowText: tooMany.join('\n') }), { ok: false, reason: 'tooMany', max: LIMITS.permissionAllowMax })
  assert.equal(isPermissionMode('default'), true)
  assert.equal(isPermissionMode('yolo'), false)
  assert.equal(isPermissionMode(''), false)
})

test('two settings are the same edit when mode and rules match (a duplicated rule does not count; a reorder does, so the save enables)', () => {
  assert.equal(samePermissionSettings(undefined, undefined), true)
  assert.equal(samePermissionSettings({ allow: ['Edit', 'Bash'] }, { allow: ['Edit', 'Bash', 'Edit'] }), true)
  assert.equal(samePermissionSettings({ allow: ['Edit', 'Bash'] }, { allow: ['Bash', 'Edit'] }), false)
  assert.equal(samePermissionSettings({ mode: 'plan' }, { mode: 'plan', allow: ['Edit'] }), false)
  assert.equal(samePermissionSettings(undefined, { mode: 'default' }), false, 'an explicit mode is a setting, not "unset"')
})

test('the member 「房间权限」 select: the two sources, then every permission mode, then rules only; the stored value maps to one and back', () => {
  assert.deepEqual([...MEMBER_PERMISSION_CHOICES], ['inherit', 'none', 'default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions', 'rules'])
  assert.equal(memberChoiceOf(undefined), 'inherit', 'a member without an entry inherits')
  assert.equal(memberChoiceOf({ inherit: true }), 'inherit')
  assert.equal(memberChoiceOf({ inherit: false }), 'none')
  assert.equal(memberChoiceOf({ inherit: false, settings: { mode: 'plan' } }), 'plan', 'a stored room mode is what the select shows')
  assert.equal(memberChoiceOf({ inherit: false, settings: { allow: ['Edit'] } }), 'rules', 'rules without a mode read as the rules entry')
  assert.equal(memberChoiceOf({ inherit: false, settings: {} }), 'rules')
  assert.deepEqual(memberPermissionOf('inherit', undefined), { inherit: true })
  assert.deepEqual(memberPermissionOf('none', undefined), { inherit: false })
  // Picking a mode saves it at once as this member's room setting and keeps the rules the room already stores.
  assert.deepEqual(memberPermissionOf('bypassPermissions', undefined), { inherit: false, settings: { mode: 'bypassPermissions' } })
  assert.deepEqual(memberPermissionOf('auto', { mode: 'plan', allow: ['Edit', 'Bash(git:*)'] }), { inherit: false, settings: { allow: ['Edit', 'Bash(git:*)'], mode: 'auto' } })
  assert.equal(memberPermissionOf('rules', undefined), undefined, 'rules without a stored setting have no wire value: the row opens its editor instead')
  assert.deepEqual(memberPermissionOf('rules', { allow: ['Edit'] }), { inherit: false, settings: { allow: ['Edit'] } })
})

test('the 「生效」 source follows the three-level rule: room replaces bot, 「不下发」 beats both, nothing set = nothing sent', () => {
  assert.deepEqual(permissionSource({ permission: undefined }, undefined), { kind: 'none' })
  assert.deepEqual(permissionSource({ permission: { mode: 'acceptEdits', allow: ['Edit'] } }, undefined), { kind: 'settings', from: 'bot', mode: 'acceptEdits', allow: ['Edit'] })
  assert.deepEqual(permissionSource({ permission: { mode: 'acceptEdits' } }, { inherit: true }), { kind: 'settings', from: 'bot', mode: 'acceptEdits', allow: undefined })
  assert.deepEqual(permissionSource({ permission: { mode: 'bypassPermissions' } }, { inherit: false }), { kind: 'none' })
  // A room setting replaces the bot's: a room mode alone does not carry the bot's rules along.
  const room = permissionSource({ permission: { mode: 'acceptEdits', allow: ['Edit'] } }, { inherit: false, settings: { mode: 'plan' } })
  assert.deepEqual(room, { kind: 'settings', from: 'room', mode: 'plan', allow: undefined })
  // A stored setting that holds nothing is "not set" at its own level.
  assert.deepEqual(permissionSource({ permission: { allow: [] } }, undefined), { kind: 'none' })
  assert.deepEqual(permissionSource({ permission: undefined }, { inherit: false, settings: {} }), { kind: 'none' })
})

test('the 「生效」 line names the source, then what it holds; only the two Claude Code kinds are sent a setting', () => {
  assert.equal(permissionSourceLine({ kind: 'none' }, t), 'members.permEffective.none')
  assert.equal(permissionSourceLine({ kind: 'settings', from: 'bot', mode: undefined, allow: undefined }, t), 'members.permEffective.bot')
  assert.equal(
    permissionSourceLine({ kind: 'settings', from: 'room', mode: 'plan', allow: ['Edit'] }, t),
    'members.permEffective.room · editor.permissionSummaryMode:mode=plan · editor.permissionSummaryAllow:count=1',
  )
  assert.deepEqual([...PERMISSION_SETTINGS_KINDS], ['claude-code', 'ccb-dev', 'antigravity'])
  assert.equal(permissionAppliesTo('claude-code'), true)
  assert.equal(permissionAppliesTo('ccb-dev'), true)
  assert.equal(permissionAppliesTo('antigravity'), true)
  assert.equal(permissionAppliesTo('dsh-agent'), false)
  assert.equal(permissionAppliesTo('cli-acp'), false, 'storable, not sent')
})

test('both locales carry every key the permission forms and the worker badge render, and the bypass warning is spelled out', () => {
  const keys = [
    'editor.permission', 'editor.permissionKindOnly', 'editor.permissionUnset', 'editor.permissionMode', 'editor.permissionMode.unset', 'editor.permissionBypassWarn', 'editor.permissionAllow',
    'editor.permissionRuleInvalid', 'editor.permissionTooMany', 'editor.permissionInvalid', 'editor.permissionSave', 'editor.permissionClear', 'editor.permissionCurrent',
    'editor.permissionSummaryMode', 'editor.permissionSummaryAllow',
    'members.roomPermission', 'members.perm.inherit', 'members.perm.none', 'members.permUnsaved',
    'members.permGroup.source', 'members.permGroup.mode', 'members.permGroup.rules', 'members.perm.rules', 'members.permRules',
    'members.permEffective.room', 'members.permEffective.bot', 'members.permEffective.none',
    'toast.permissionSaved', 'toast.permissionCleared', 'toast.memberPermissionSaved', 'toast.memberPermissionInherited', 'toast.memberPermissionNone',
    'card.workerApprovalTitle',
    ...AGENT_PERMISSION_MODES.map((mode) => `editor.permissionMode.${mode}`),
    ...WORKER_CARD_STATES.map((state) => `card.worker.${state}`),
  ]
  for (const locale of ['zh', 'en'] as const) {
    const dictionary = DICTIONARY[locale] as Record<string, string>
    for (const key of keys) assert.ok(typeof dictionary[key] === 'string' && dictionary[key]!.length > 0, `${locale}: ${key}`)
    assert.match(dictionary['editor.permissionUnset']!, /CLI/, 'the default says the CLI runs on its own configuration')
    assert.ok(!dictionary['editor.permissionBypassWarn']!.includes('{'), 'the warning is plain text')
    assert.match(dictionary['editor.permissionMode.bypassPermissions']!, /bypassPermissions/, 'the option spells the CLI\'s own mode name')
  }
  assert.match(DICTIONARY.zh['editor.permissionUnset'], /不下发/)
  assert.match(DICTIONARY.en['editor.permissionUnset'], /[Nn]othing is sent/)
})
