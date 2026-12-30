/**
 * I1: `claude-code` and `ccb-dev` are agent kinds of their own next to `dsh-agent` and `cli-acp` —
 * on the wire (`AgentRefDto`), in the enums, and in the commands that carry a binding. An external
 * kind has the same `{ kind, command, args }` shape; an unknown kind and a blank command are refused.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CreateBotCommandSchema, UpdateBotCommandSchema } from '../../shared/protocol/commands.ts'
import { AgentRefDtoSchema, BotDtoSchema } from '../../shared/protocol/dto.ts'
import { AGENT_DEFAULT_COMMANDS, AGENT_KINDS, BACKEND_KINDS, CLAUDE_STREAM_JSON_KINDS, EXTERNAL_AGENT_KINDS } from '../../shared/protocol/enums.ts'

const commandId = 'cmd-0123456789'
const bot = { id: 'b1', name: 'Ada', avatarColor: '#123456', homeDir: '/data/dsh-bot-rooms/bots/b1/', workingDirs: [], paused: false }

test('the kinds: six agent kinds, five external ones sharing { kind, command, args }, two of them stream-json; every backend kind is an agent kind', () => {
  assert.deepEqual([...AGENT_KINDS], ['dsh-agent', 'cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'])
  assert.deepEqual([...EXTERNAL_AGENT_KINDS], ['cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'])
  assert.deepEqual([...CLAUDE_STREAM_JSON_KINDS], ['claude-code', 'ccb-dev'])
  assert.deepEqual([...BACKEND_KINDS].sort(), [...AGENT_KINDS].sort())
  assert.equal(new Set(AGENT_KINDS).size, AGENT_KINDS.length, 'no duplicate kind')
  assert.equal(AGENT_DEFAULT_COMMANDS['claude-code'], 'claude')
  assert.equal(AGENT_DEFAULT_COMMANDS['ccb-dev'], 'ccb-dev')
  assert.equal(AGENT_DEFAULT_COMMANDS.antigravity, 'agy')
})

test('AgentRefDto: each external kind parses with its own kind and defaults args to []; dsh-agent takes nothing else that survives', () => {
  for (const kind of EXTERNAL_AGENT_KINDS) {
    assert.deepEqual(AgentRefDtoSchema.parse({ kind, command: kind === 'cli-acp' ? 'ws' : AGENT_DEFAULT_COMMANDS[kind] }), { kind, command: kind === 'cli-acp' ? 'ws' : AGENT_DEFAULT_COMMANDS[kind], args: [] })
    assert.deepEqual(AgentRefDtoSchema.parse({ kind, command: 'x', args: ['a', 'b'] }), { kind, command: 'x', args: ['a', 'b'] })
  }
  assert.deepEqual(AgentRefDtoSchema.parse({ kind: 'dsh-agent' }), { kind: 'dsh-agent' })
  // The two new kinds are separate union members: a claude-code value never reads back as ccb-dev or cli-acp.
  assert.equal(AgentRefDtoSchema.parse({ kind: 'ccb-dev', command: 'ccb-dev' }).kind, 'ccb-dev')
})

test('AgentRefDto rejects an unknown kind, a blank command, non-string args, and a binding without a command', () => {
  for (const kind of EXTERNAL_AGENT_KINDS) {
    assert.equal(AgentRefDtoSchema.safeParse({ kind, command: '' }).success, false, `${kind}: blank command`)
    assert.equal(AgentRefDtoSchema.safeParse({ kind, command: 'x', args: 'not-a-list' }).success, false, `${kind}: args must be an array`)
    assert.equal(AgentRefDtoSchema.safeParse({ kind, command: 'x', args: [1] }).success, false, `${kind}: args must be strings`)
    assert.equal(AgentRefDtoSchema.safeParse({ kind, args: [] }).success, false, `${kind}: command is required`)
  }
  // `min(1)` is the wire rule; a whitespace-only command is refused by the Facade (`host/bots`, trimmed there).
  assert.equal(AgentRefDtoSchema.safeParse({ kind: 'ccb-dev', command: '   ' }).success, true)
  assert.equal(AgentRefDtoSchema.safeParse({ kind: 'unknown-cli', command: 'codex' }).success, false, 'unknown kind')
  assert.equal(AgentRefDtoSchema.safeParse({ kind: 'claude' }).success, false)
  assert.equal(AgentRefDtoSchema.safeParse({ kind: 'claude-code' }).success, false, 'the kind alone is not a binding')
  assert.deepEqual(AgentRefDtoSchema.parse({ kind: 'dsh-agent', command: 'x', args: ['y'] }), { kind: 'dsh-agent' }, 'unknown keys of the built-in kind are dropped')
})

test('bot.create / bot.update carry each kind unchanged; the DTO reports the stored kind', () => {
  const refs = [
    { kind: 'antigravity', command: 'agy', args: [] },
    { kind: 'codex', command: 'codex', args: [] },
    { kind: 'dsh-agent' }, { kind: 'cli-acp', command: 'ws', args: ['acp'] },
    { kind: 'claude-code', command: 'claude', args: [] }, { kind: 'ccb-dev', command: 'ccb-dev', args: ['--model', 'x'] },
  ] as const
  for (const agent of refs) {
    const parsedAgent = AgentRefDtoSchema.parse(agent)
    assert.deepEqual(CreateBotCommandSchema.parse({ commandId, type: 'bot.create', name: 'Ada', agent }).agent, parsedAgent)
    assert.deepEqual(UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent } }).patch, { agent: parsedAgent })
    assert.deepEqual(BotDtoSchema.parse({ ...bot, agent }).agent, parsedAgent)
  }
  for (const kind of ['claude-code', 'ccb-dev'] as const) {
    assert.equal(UpdateBotCommandSchema.safeParse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent: { kind, command: '' } } }).success, false, `${kind}: blank command`)
    assert.equal(CreateBotCommandSchema.safeParse({ commandId, type: 'bot.create', name: 'Ada', agent: { kind, command: 'x', args: 'nope' } }).success, false, `${kind}: args must be an array`)
  }
  assert.equal(CreateBotCommandSchema.parse({ commandId, type: 'bot.create', name: 'Ada' }).agent.kind, 'dsh-agent', 'no binding given → the built-in agent')
})
