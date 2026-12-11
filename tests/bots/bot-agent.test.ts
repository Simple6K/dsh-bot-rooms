/**
 * A bot's backend binding is editable after creation (C; decision 4 「bot 只绑 agent」): the editor's
 * `bot.update { patch.agent }` reaches the record and the DTO — a `cli-acp` binding keeps command
 * and arguments, switching back to the built-in agent drops them.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAppHarness, disposeAll } from '../helpers/app-harness.ts'
import { botToDto } from '../../host/api/dto.ts'

describe('bot backend binding (decision 4)', () => {
  it('bot.update patch.agent rebinds the bot to cli-acp and back to the built-in agent', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Ada' })
      assert.deepEqual(botToDto(bot).agent, { kind: 'dsh-agent' })
      const external = await facade.bots.update(bot.id, { agent: { kind: 'cli-acp', command: 'claude', args: ['--acp', '--verbose'] } })
      assert.deepEqual(botToDto(external).agent, { kind: 'cli-acp', command: 'claude', args: ['--acp', '--verbose'] })
      assert.equal(external.name, 'Ada', 'a binding change touches nothing else')
      const back = await facade.bots.update(bot.id, { agent: { kind: 'dsh-agent' } })
      assert.deepEqual(botToDto(back).agent, { kind: 'dsh-agent' })
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
