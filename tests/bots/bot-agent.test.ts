/**
 * A bot's backend binding is editable after creation (C; decision 4 「bot 只绑 agent」): the editor's
 * `bot.update { patch.agent }` reaches the record and the DTO — an external binding (`cli-acp`,
 * `claude-code`, `ccb-dev`) keeps its own kind, command and arguments, switching back to the built-in
 * agent drops them (I1: the two Claude Code kinds never collapse into another kind).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAppHarness, disposeAll } from '../helpers/app-harness.ts'
import { botToDto } from '../../host/api/dto.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'

const bindings = [
  { kind: 'cli-acp', command: 'ws', args: ['acp'] },
  { kind: 'claude-code', command: 'claude', args: [] },
  { kind: 'ccb-dev', command: 'ccb-dev', args: ['--resume', 's1'] },
  { kind: 'antigravity', command: 'agy', args: ['--agent', 'custom'] },
] as const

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

  it('I1 · each external kind can be created and updated as itself: the record, the domain bot and the DTO all keep the kind', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage } = h.app()
      for (const [index, agent] of bindings.entries()) {
        const created = await facade.bots.create({ name: `Bot ${String(index)}`, agent })
        assert.equal(created.agent.kind, agent.kind)
        assert.deepEqual(botToDto(created).agent, agent)
        assert.deepEqual(storage.bots.get(created.id)?.agent, { kind: agent.kind, command: agent.command, args: [...agent.args] }, `${agent.kind}: stored as written`)
        // Rebinding from one external kind to another is a kind change, not a command edit.
        const next = bindings[(index + 1) % bindings.length]!
        const updated = await facade.bots.update(created.id, { agent: next })
        assert.deepEqual(botToDto(updated).agent, next)
        assert.deepEqual(storage.bots.get(created.id)?.agent, { kind: next.kind, command: next.command, args: [...next.args] })
        assert.equal(facade.bots.get(created.id)?.agent.kind, next.kind)
      }
    } finally {
      await h.cleanup()
    }
  })

  it('I1 · a binding without a usable command, or with non-string arguments, is refused for every external kind; the bot is unchanged', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Ada' })
      for (const kind of ['cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const) {
        await assert.rejects(facade.bots.create({ name: `X ${kind}`, agent: { kind, command: '   ', args: [] } }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes(kind))
        await assert.rejects(facade.bots.update(bot.id, { agent: { kind, command: '', args: [] } }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes(kind))
        await assert.rejects(
          facade.bots.update(bot.id, { agent: { kind, command: 'x', args: [1] as unknown as string[] } }),
          (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && /array of strings/.test(error.message),
        )
        assert.deepEqual(facade.bots.get(bot.id)?.agent, { kind: 'dsh-agent' }, `${kind}: the refused update changed nothing`)
      }
      assert.equal(facade.bots.list().length, 1, 'no refused create left a bot behind')
    } finally {
      await h.cleanup()
    }
  })

  it('S6 · a permission-bypassing start flag is refused for claude-code and ccb-dev (both spellings), kept for cli-acp; restrictive flags stay; the bot is unchanged', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Ada' })
      for (const kind of ['claude-code', 'ccb-dev'] as const) {
        for (const args of [['--dangerously-skip-permissions'], ['--permission-mode', 'bypassPermissions'], ['--permission-mode=dontAsk'], ['--allow-dangerously-skip-permissions'], ['--settings', '~/.claude/bypass.json'], ['--allowedTools', 'Bash'], ['--allowed-tools=Write'], ['--model', 'sonnet', '--dangerously-skip-permissions']]) {
          await assert.rejects(
            facade.bots.update(bot.id, { agent: { kind, command: 'x', args: [...args] } }),
            (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes('bypass the room\'s approval cards') && error.message.includes('--dangerously-skip-permissions') && error.message.includes('--settings'),
            `${kind} ${args.join(' ')}`,
          )
        }
        assert.deepEqual(facade.bots.get(bot.id)?.agent, { kind: 'dsh-agent' }, `${kind}: the refused update changed nothing`)
        await assert.rejects(facade.bots.create({ name: `X ${kind}`, agent: { kind, command: 'x', args: ['--dangerously-skip-permissions'] } }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
      }
      assert.equal(facade.bots.list().length, 1, 'no refused create left a bot behind')
      // Restricting tools is a person's own business, and a model flag is not a flag of ours; other kinds are not ours to police.
      const kept = await facade.bots.update(bot.id, { agent: { kind: 'ccb-dev', command: 'ccb-dev', args: ['--tools', 'Read,Bash', '--disallowedTools', 'WebSearch', '--model', 'opus'] } })
      assert.deepEqual(botToDto(kept).agent, { kind: 'ccb-dev', command: 'ccb-dev', args: ['--tools', 'Read,Bash', '--disallowedTools', 'WebSearch', '--model', 'opus'] })
      const acp = await facade.bots.update(bot.id, { agent: { kind: 'cli-acp', command: 'ws', args: ['acp', '--dangerously-skip-permissions'] } })
      assert.deepEqual(botToDto(acp).agent, { kind: 'cli-acp', command: 'ws', args: ['acp', '--dangerously-skip-permissions'] }, 'an ACP CLI has its own flag names; the stream-json rule does not reach it')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
