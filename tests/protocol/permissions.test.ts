/**
 * The permission-setting contract (the three-level rule, level shapes on the wire): `AgentPermissionSettings`
 * (mode enum, allow rules limited / de-duplicated / capped), the member tri-state `MemberPermission`
 * (inherit / send nothing / send these — strict, so a mistyped key cannot turn "send these" into "send nothing"),
 * the commands and DTOs that carry them, and the old shapes that must still parse byte for byte.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandDtoSchema, CreateBotCommandSchema, UpdateBotCommandSchema } from '../../shared/protocol/commands.ts'
import { BotDtoSchema, RoomDtoSchema, StateDtoSchema } from '../../shared/protocol/dto.ts'
import { AGENT_PERMISSION_MODES, CLAUDE_STREAM_JSON_KINDS, PERMISSION_SETTINGS_KINDS } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { AgentPermissionSettingsSchema, MemberPermissionMapSchema, MemberPermissionSchema, PERMISSION_RULE_RE } from '../../shared/protocol/permission.ts'

const commandId = 'cmd-0123456789'
const bot = { id: 'b1', name: 'Ada', avatarColor: '#123456', homeDir: '/data/dsh-bot-rooms/bots/b1/', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false }

test('the modes are the CLI\'s own --permission-mode choices; the stream-json kinds and antigravity are sent settings', () => {
  assert.deepEqual([...AGENT_PERMISSION_MODES], ['default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions'])
  assert.deepEqual([...PERMISSION_SETTINGS_KINDS], [...CLAUDE_STREAM_JSON_KINDS, 'antigravity'])
})

test('a setting: mode only, allow only, both; rules are trimmed, de-duplicated (order kept) and capped; an empty setting is refused', () => {
  assert.deepEqual(AgentPermissionSettingsSchema.parse({ mode: 'acceptEdits' }), { mode: 'acceptEdits' })
  assert.deepEqual(AgentPermissionSettingsSchema.parse({ allow: ['Edit', 'Write', 'Bash(git:*)'] }), { allow: ['Edit', 'Write', 'Bash(git:*)'] })
  assert.deepEqual(AgentPermissionSettingsSchema.parse({ mode: 'dontAsk', allow: ['Edit', ' Write ', 'Edit'] }), { mode: 'dontAsk', allow: ['Edit', 'Write'] })
  for (const mode of AGENT_PERMISSION_MODES) assert.deepEqual(AgentPermissionSettingsSchema.parse({ mode }).mode, mode)
  assert.equal(AgentPermissionSettingsSchema.safeParse({}).success, false, 'an empty setting names nothing')
  assert.equal(AgentPermissionSettingsSchema.safeParse({ allow: [] }).success, false, 'an empty rule list names nothing')
  assert.equal(AgentPermissionSettingsSchema.safeParse({ mode: 'yolo' }).success, false)
  assert.equal(AgentPermissionSettingsSchema.safeParse({ mode: 'Default' }).success, false)
  assert.equal(AgentPermissionSettingsSchema.safeParse({ mode: 'default', allow: 'Edit' }).success, false, 'a single string is not a list')
  assert.equal(AgentPermissionSettingsSchema.safeParse({ allow: ['Edit', 42] }).success, false)
  assert.equal(AgentPermissionSettingsSchema.safeParse({ mode: 'default', extra: 1 }).success, true, 'an unknown key of a setting is dropped (nothing extra is ever sent)')
  const many = Array.from({ length: LIMITS.permissionAllowMax }, (_value, index) => `Tool${String(index)}`)
  assert.equal(AgentPermissionSettingsSchema.parse({ allow: many }).allow?.length, LIMITS.permissionAllowMax)
  assert.equal(AgentPermissionSettingsSchema.safeParse({ allow: [...many, 'ToolX'] }).success, false, `more than ${String(LIMITS.permissionAllowMax)} rules`)
})

test('a rule is a tool name with at most one (specifier): what the CLI splits a list on cannot appear outside the parentheses', () => {
  for (const rule of ['Edit', 'Write', 'Read', 'Bash', 'Bash(git:*)', ' Write ', 'Bash(git commit:*)', 'Bash(echo a,b)', 'Read(//srv/app/**)', 'Edit(~/.config/**)', 'mcp__bot_rooms_prompt__bot_rooms_prompt', 'WebSearch(domain:example.com)']) {
    assert.equal(AgentPermissionSettingsSchema.safeParse({ allow: [rule] }).success, true, rule)
  }
  for (const rule of ['', '   ', 'Bash(git:*', 'Bash)git(', 'Bash((x))', 'Edit\nWrite', '--allowedTools', 'Bash(*) Edit', '(x)', 'a'.repeat(LIMITS.permissionRuleMaxChars + 1), 'Bash(rm -rf /\u0000)']) {
    assert.equal(AgentPermissionSettingsSchema.safeParse({ allow: [rule] }).success, false, JSON.stringify(rule))
  }
  assert.equal(PERMISSION_RULE_RE.test('Bash(git commit:*)'), true, 'a space inside the parentheses is part of the rule')
  assert.equal(PERMISSION_RULE_RE.test('Bash(git:*) Edit'), false, 'a space outside splits two rules in the CLI')
})

test('the member tri-state: inherit, send nothing, send these — and nothing else', () => {
  assert.deepEqual(MemberPermissionSchema.parse({ inherit: true }), { inherit: true })
  assert.deepEqual(MemberPermissionSchema.parse({ inherit: false }), { inherit: false })
  assert.deepEqual(MemberPermissionSchema.parse({ inherit: false, settings: { mode: 'plan' } }), { inherit: false, settings: { mode: 'plan' } })
  assert.deepEqual(MemberPermissionSchema.parse({ inherit: false, settings: { mode: 'auto', allow: ['Edit', 'Edit'] } }), { inherit: false, settings: { mode: 'auto', allow: ['Edit'] } })
  assert.equal(MemberPermissionSchema.safeParse({ inherit: true, settings: { mode: 'plan' } }).success, false, 'an inheriting member carries nothing to send')
  assert.equal(MemberPermissionSchema.safeParse({ inherit: false, settings: {} }).success, false, '"send these" needs something to send; bare { inherit: false } is "send nothing"')
  assert.equal(MemberPermissionSchema.safeParse({ inherit: 'yes' }).success, false)
  assert.equal(MemberPermissionSchema.safeParse({}).success, false, 'inherit is the discriminator')
  // A mistyped key must be refused, not read as the bare "send nothing".
  assert.equal(MemberPermissionSchema.safeParse({ inherit: false, settigns: { mode: 'plan' } }).success, false)
  assert.equal(MemberPermissionSchema.safeParse({ inherit: false, mode: 'plan' }).success, false, 'a setting sits under `settings`')
  assert.deepEqual(MemberPermissionMapSchema.parse({ b1: { inherit: false }, b2: { inherit: false, settings: { allow: ['Edit'] } } }), { b1: { inherit: false }, b2: { inherit: false, settings: { allow: ['Edit'] } } })
  assert.equal(MemberPermissionMapSchema.safeParse({ '': { inherit: true } }).success, false, 'a member id is non-empty')
})

test('bot.create / bot.update carry the setting; update clears it with null; the bot DTO reports it and an old bot is unchanged', () => {
  const permission = { mode: 'bypassPermissions' as const, allow: ['Bash(git:*)', 'Write'] }
  assert.equal(CreateBotCommandSchema.parse({ commandId, type: 'bot.create', name: 'Ada' }).permission, undefined, 'no setting by default')
  assert.deepEqual(CreateBotCommandSchema.parse({ commandId, type: 'bot.create', name: 'Ada', permission }).permission, permission)
  assert.deepEqual(UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { permission } }).patch, { permission })
  assert.deepEqual(UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { permission: null } }).patch, { permission: null })
  assert.equal('permission' in UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { paused: true } }).patch, false, 'an absent patch key leaves the setting alone')
  assert.equal(CreateBotCommandSchema.safeParse({ commandId, type: 'bot.create', name: 'Ada', permission: { mode: 'nope' } }).success, false)
  assert.equal(UpdateBotCommandSchema.safeParse({ commandId, type: 'bot.update', botId: 'b1', patch: { permission: {} } }).success, false)
  assert.deepEqual(BotDtoSchema.parse(bot), bot, 'an old bot parses byte for byte (no default is added)')
  assert.deepEqual(BotDtoSchema.parse({ ...bot, permission }).permission, permission)
  assert.equal(BotDtoSchema.safeParse({ ...bot, permission: null }).success, false, 'the DTO never reports null')
})

test('room.addMember takes an optional setting; room.setMemberPermission is a command of its own; the room DTO lists only explicit settings', () => {
  const permission = { mode: 'bypassPermissions' as const, allow: ['Bash(git:*)', 'Write'] }
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'room.addMember', roomId: 'r1', botId: 'b1' }), { commandId, type: 'room.addMember', roomId: 'r1', botId: 'b1' })
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'room.addMember', roomId: 'r1', botId: 'b1', permission: { inherit: false } }), { commandId, type: 'room.addMember', roomId: 'r1', botId: 'b1', permission: { inherit: false } })
  assert.deepEqual(
    CommandDtoSchema.parse({ commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1', permission: { inherit: false, settings: { mode: 'plan' } } }),
    { commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1', permission: { inherit: false, settings: { mode: 'plan' } } },
  )
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1', permission: { inherit: true } }), { commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1', permission: { inherit: true } }, 'clearing is the inherit state')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1' }).success, false, 'the setting is required')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.setMemberPermission', roomId: 'r1', botId: 'b1', permission: {} }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.addMember', roomId: 'r1', botId: 'b1', permission: { inherit: false, settings: {} } }).success, false)
  const room = { id: 'r1', name: 'Room', memberIds: ['b1', 'b2'], replyMode: 'mentions' }
  assert.deepEqual(RoomDtoSchema.parse(room), room, 'an old room parses byte for byte')
  assert.deepEqual(RoomDtoSchema.parse({ ...room, memberPermissions: { b2: { inherit: false, settings: { allow: ['Edit'] } } } }).memberPermissions, { b2: { inherit: false, settings: { allow: ['Edit'] } } })
  assert.equal(RoomDtoSchema.safeParse({ ...room, memberPermissions: { b2: { inherit: 'nope' } } }).success, false)
  assert.equal(StateDtoSchema.safeParse({ epoch: 'e', atSeq: 0, bots: [{ ...bot, permission }], rooms: [], posts: [], items: [], turns: [], room: { ...room, memberPermissions: {} } }).success, true)
})
