/**
 * `client/panel/agentDraft`: the backend binding a person picks for a bot (decision 4 — an agent,
 * never a model) maps to the wire `agent` and back; a `cli-acp` draft without a command has no wire
 * value yet (its form keeps the save disabled), and the round trip of a stored binding is clean.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { agentDraftOf, agentRefOf, BUILTIN_AGENT, sameAgent } from '../../client/panel/agentDraft.ts'

test('the built-in binding round-trips and is the same binding however it was written', () => {
  assert.deepEqual(agentRefOf(BUILTIN_AGENT), { kind: 'dsh-agent' })
  assert.deepEqual(agentDraftOf({ kind: 'dsh-agent' }), BUILTIN_AGENT)
  assert.equal(sameAgent({ kind: 'dsh-agent' }, { kind: 'dsh-agent' }), true)
  assert.equal(sameAgent({ kind: 'dsh-agent' }, { kind: 'cli-acp', command: 'claude', args: [] }), false)
})

test('a cli-acp draft becomes command + one trimmed argument per non-empty line; no command means no wire value', () => {
  const wire = { kind: 'cli-acp' as const, command: 'claude', args: ['--acp', '--verbose'] }
  const draft = agentDraftOf(wire)
  assert.deepEqual(draft, { kind: 'cli-acp', command: 'claude', argsText: '--acp\n--verbose' })
  assert.deepEqual(agentRefOf(draft), wire)
  assert.equal(sameAgent(agentRefOf(draft) as typeof wire, wire), true)
  assert.deepEqual(agentRefOf({ kind: 'cli-acp', command: '  claude  ', argsText: '\n --acp \n\n' }), { kind: 'cli-acp', command: 'claude', args: ['--acp'] })
  assert.equal(agentRefOf({ kind: 'cli-acp', command: '   ', argsText: '--acp' }), undefined)
  assert.equal(sameAgent(wire, { kind: 'cli-acp', command: 'claude', args: ['--verbose', '--acp'] }), false, 'argument order is part of the binding')
})
