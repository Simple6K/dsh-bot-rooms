/**
 * The bot-level permission setting through the real composition root: `create` / `update` store what the wire
 * admits, an empty setting and `null` store nothing (the key leaves the record), an invalid one is `invalidRequest`
 * and changes nothing, every kind may store one (only the stream-json kinds are sent it), the DTO reports it, a
 * restart keeps it — and the structured setting does not open a second door for the flags 「启动参数」 refuses.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAppHarness, disposeAll } from '../helpers/app-harness.ts'
import { botToDto, permissionSettingsToDto } from '../../host/api/dto.ts'
import { permissionRecordOf } from '../../host/bots/index.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'

const invalidRequest = (error: unknown): boolean => error instanceof BotRoomsError && error.code === 'invalidRequest'

describe('bot permission setting (three-level rule, bot level)', () => {
  it('create stores the setting as written; update replaces it; null clears it; the DTO follows and a restart keeps it', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      const created = await facade.bots.create({ name: 'Ada', agent: { kind: 'ccb-dev', command: 'ccb-dev', args: [] }, permission: { mode: 'acceptEdits', allow: ['Edit', 'Write'] } })
      assert.deepEqual(created.permission, { mode: 'acceptEdits', allow: ['Edit', 'Write'] })
      assert.deepEqual(storage.bots.get(created.id)?.permission, { mode: 'acceptEdits', allow: ['Edit', 'Write'] })
      assert.deepEqual(botToDto(created).permission, { mode: 'acceptEdits', allow: ['Edit', 'Write'] })

      // A patch without `permission` leaves the stored one alone.
      const renamed = await facade.bots.update(created.id, { name: 'Grace' })
      assert.equal(renamed.name, 'Grace')
      assert.deepEqual(renamed.permission, { mode: 'acceptEdits', allow: ['Edit', 'Write'] })

      const replaced = await facade.bots.update(created.id, { permission: { mode: 'plan' } })
      assert.deepEqual(replaced.permission, { mode: 'plan' }, 'a new setting replaces the old one, it does not merge')
      assert.deepEqual(storage.bots.get(created.id)?.permission, { mode: 'plan' })

      const cleared = await facade.bots.update(created.id, { permission: null })
      assert.equal(cleared.permission, undefined)
      assert.equal('permission' in (storage.bots.get(created.id) ?? {}), false, 'a cleared setting leaves no key: it is stored like one that never existed')
      assert.equal('permission' in botToDto(cleared), false, 'the DTO does not report `permission: undefined`')

      await facade.bots.update(created.id, { permission: { allow: ['Bash(git:*)'] } })
      await h.restart()
      assert.deepEqual(h.app().facade.bots.get(created.id)?.permission, { allow: ['Bash(git:*)'] })
      assert.deepEqual(botToDto(h.app().facade.bots.get(created.id) as never).permission, { allow: ['Bash(git:*)'] })
    } finally {
      await h.cleanup()
    }
  })

  it('the stored form is a copy and "default" is an explicit mode; the DTO mapper leaves out what is not set', () => {
    const allow = ['Edit']
    assert.deepEqual(permissionRecordOf({ mode: 'default', allow }), { mode: 'default', allow: ['Edit'] }, '"default" is a mode a room can override a wider bot setting with, not an empty setting')
    assert.notEqual(permissionRecordOf({ allow })?.allow, allow, 'the stored list is not the caller\'s list')
    assert.equal(permissionRecordOf(null), undefined)
    assert.equal(permissionRecordOf(undefined), undefined)
    assert.deepEqual(permissionSettingsToDto({ mode: 'default' }), { mode: 'default' })
    assert.deepEqual(permissionSettingsToDto({ allow: ['Edit'] }), { allow: ['Edit'] })
  })

  it('an invalid setting is refused at create and at update (invalidRequest), and the bot is unchanged', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      const bot = await facade.bots.create({ name: 'Ada', permission: { mode: 'plan' } })
      const before = storage.bots.get(bot.id)
      for (const bad of [
        {}, { allow: [] }, { mode: 'yolo' }, { allow: 'Edit' }, { allow: [''] }, { allow: ['Bash(git:*'] }, { allow: ['--allowedTools'] },
        { allow: Array.from({ length: 51 }, (_value, index) => `T${String(index)}`) },
      ]) {
        await assert.rejects(facade.bots.create({ name: `X ${JSON.stringify(bad)}`, permission: bad as never }), invalidRequest, JSON.stringify(bad))
        await assert.rejects(facade.bots.update(bot.id, { permission: bad as never }), invalidRequest, JSON.stringify(bad))
      }
      assert.deepEqual(storage.bots.get(bot.id), before, 'a refused update changed nothing')
      assert.equal(facade.bots.list().length, 1, 'no refused create left a bot behind')
    } finally {
      await h.cleanup()
    }
  })

  it('every kind stores a setting (dsh-agent and cli-acp too: saved, not sent this round); switching the binding keeps it', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      for (const [index, agent] of ([
        { kind: 'dsh-agent' }, { kind: 'cli-acp', command: 'ws', args: ['acp'] }, { kind: 'claude-code', command: 'claude', args: [] },
      ] as const).entries()) {
        const bot = await facade.bots.create({ name: `Bot ${String(index)}`, agent, permission: { mode: 'dontAsk' } })
        assert.deepEqual(botToDto(bot).permission, { mode: 'dontAsk' }, `${agent.kind}`)
      }
      const bot = await facade.bots.create({ name: 'Mover', agent: { kind: 'ccb-dev', command: 'ccb-dev', args: [] }, permission: { allow: ['Write'] } })
      const moved = await facade.bots.update(bot.id, { agent: { kind: 'cli-acp', command: 'ws', args: ['acp'] } })
      assert.deepEqual(moved.permission, { allow: ['Write'] }, 'the setting belongs to the bot, not to the binding')
    } finally {
      await h.cleanup()
    }
  })

  it('the structured setting is the only door: a permission flag typed into the args stays refused, with or without a structured setting', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      const bot = await facade.bots.create({ name: 'Ada', agent: { kind: 'ccb-dev', command: 'ccb-dev', args: [] }, permission: { mode: 'bypassPermissions', allow: ['Write'] } })
      assert.deepEqual(storage.bots.get(bot.id)?.agent, { kind: 'ccb-dev', command: 'ccb-dev', args: [] }, 'the setting is stored on its own; no flag is written into the args')
      for (const refused of [['--permission-mode', 'plan'], ['--permission-mode=bypassPermissions'], ['--allowedTools', 'Edit'], ['--allowed-tools=Edit'], ['--dangerously-skip-permissions']]) {
        await assert.rejects(facade.bots.update(bot.id, { agent: { kind: 'ccb-dev', command: 'ccb-dev', args: refused } }), (error: unknown) => invalidRequest(error) && error instanceof BotRoomsError && error.message.includes(refused[0] ?? ''))
      }
      assert.deepEqual(storage.bots.get(bot.id)?.agent, { kind: 'ccb-dev', command: 'ccb-dev', args: [] }, 'the refused binding changed nothing')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
