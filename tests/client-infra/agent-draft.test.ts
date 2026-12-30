/**
 * `client/panel/agentDraft`: the backend binding a person picks for a bot (decision 4 — an agent,
 * never a model) maps to the wire `agent` and back; an external draft without a command has no wire
 * value yet (its form keeps the save disabled), and the round trip of a stored binding is clean.
 * I1: the selector lists five kinds; Claude Code and CCB Dev are separate rows that pre-fill their
 * own default command (`claude` / `ccb-dev`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AGENT_KINDS, AGENT_DEFAULT_COMMANDS } from '../../shared/protocol/enums.ts'
import { agentDraftOf, agentDraftOfKind, agentNameOf, agentRefOf, AGENT_KIND_LIST, CHATGPT_MAC_CODEX, BUILTIN_AGENT, isAgentKind, isExternalAgentKind, sameAgent } from '../../client/panel/agentDraft.ts'
import { DICTIONARY, type BotRoomsTranslate } from '../../client/locale.ts'

const t: BotRoomsTranslate = (key) => key

test('the selector lists the six kinds in a fixed order — DSH 自带, Antigravity, Codex, Claude Code, CCB Dev, ACP CLI — and the wire union is the same set', () => {
  assert.deepEqual([...AGENT_KIND_LIST], ['dsh-agent', 'antigravity', 'codex', 'claude-code', 'ccb-dev', 'cli-acp'])
  assert.deepEqual([...AGENT_KIND_LIST].sort(), [...AGENT_KINDS].sort())
  assert.equal(AGENT_KIND_LIST.length, new Set(AGENT_KIND_LIST).size)
  assert.ok(Object.isFrozen(AGENT_KIND_LIST))
})

test('the built-in binding round-trips and is the same binding however it was written', () => {
  assert.deepEqual(agentRefOf(BUILTIN_AGENT), { kind: 'dsh-agent' })
  assert.deepEqual(agentDraftOf({ kind: 'dsh-agent' }), BUILTIN_AGENT)
  assert.equal(sameAgent({ kind: 'dsh-agent' }, { kind: 'dsh-agent' }), true)
  assert.equal(sameAgent({ kind: 'dsh-agent' }, { kind: 'cli-acp', command: 'claude', args: [] }), false)
  assert.equal(sameAgent({ kind: 'dsh-agent' }, { kind: 'claude-code', command: 'claude', args: [] }), false)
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

test('I1 · Claude Code and CCB Dev are separate kinds: each round-trips as itself and is never the same binding as the other', () => {
  const claudeCode = { kind: 'claude-code' as const, command: 'claude', args: [] }
  const ccbDev = { kind: 'ccb-dev' as const, command: 'ccb-dev', args: ['--model', 'x'] }
  assert.deepEqual(agentDraftOf(claudeCode), { kind: 'claude-code', command: 'claude', argsText: '' })
  assert.deepEqual(agentRefOf(agentDraftOf(claudeCode)), claudeCode)
  assert.deepEqual(agentDraftOf(ccbDev), { kind: 'ccb-dev', command: 'ccb-dev', argsText: '--model\nx' })
  assert.deepEqual(agentRefOf(agentDraftOf(ccbDev)), ccbDev)
  assert.equal(sameAgent(claudeCode, ccbDev), false)
  assert.equal(sameAgent(claudeCode, { kind: 'cli-acp', command: 'claude', args: [] }), false, 'the same command under another kind is another binding')
  assert.equal(sameAgent(claudeCode, { kind: 'claude-code', command: '/opt/claude', args: [] }), false)
  assert.equal(sameAgent(claudeCode, { kind: 'claude-code', command: 'claude', args: [] }), true)
  assert.equal(agentRefOf({ kind: 'ccb-dev', command: ' ', argsText: '' }), undefined, 'no command → no wire value, save stays disabled')
})

test('I1 · picking a kind pre-fills its own default: Claude Code → claude, CCB Dev → ccb-dev, ACP CLI → typed by hand; a hand-typed command survives a kind switch', () => {
  const codex = agentDraftOfKind('codex', { kind: 'claude-code', command: 'claude', argsText: '--verbose' })
  assert.deepEqual(codex, { kind: 'codex', command: 'codex', argsText: '' })
  const agy = agentDraftOfKind('antigravity', { kind: 'cli-acp', command: '', argsText: 'acp' })
  assert.deepEqual(agy, { kind: 'antigravity', command: 'agy', argsText: '' }, 'switching from cli-acp clears transport args like acp')
  assert.equal(agentDraftOfKind('claude-code', { ...codex, command: CHATGPT_MAC_CODEX }).command, 'claude')
  assert.deepEqual(agentRefOf(codex), { kind: 'codex', command: 'codex', args: [] })
  assert.deepEqual(agentDraftOfKind('claude-code', BUILTIN_AGENT), { kind: 'claude-code', command: 'claude', argsText: '' })
  assert.deepEqual(agentDraftOfKind('ccb-dev', BUILTIN_AGENT), { kind: 'ccb-dev', command: 'ccb-dev', argsText: '' })
  assert.deepEqual(agentDraftOfKind('cli-acp', BUILTIN_AGENT), { kind: 'cli-acp', command: '', argsText: '' })
  assert.deepEqual(agentDraftOfKind('dsh-agent', { kind: 'ccb-dev', command: 'ccb-dev', argsText: '--x' }), BUILTIN_AGENT)
  // Another kind's default is replaced by this kind's default; arguments carry over.
  assert.deepEqual(agentDraftOfKind('ccb-dev', agentDraftOfKind('claude-code')), { kind: 'ccb-dev', command: 'ccb-dev', argsText: '' })
  assert.deepEqual(agentDraftOfKind('cli-acp', agentDraftOfKind('ccb-dev')), { kind: 'cli-acp', command: '', argsText: '' })
  // A command a person typed is kept across the switch; going back to the first kind keeps it too.
  const typed = { kind: 'claude-code' as const, command: '/opt/claude', argsText: '--verbose' }
  assert.deepEqual(agentDraftOfKind('dsh-agent', typed), BUILTIN_AGENT)
  assert.deepEqual(agentDraftOfKind('ccb-dev', typed), { kind: 'ccb-dev', command: '/opt/claude', argsText: '--verbose' })
  assert.equal(agentRefOf(agentDraftOfKind('ccb-dev', typed))?.kind, 'ccb-dev', 'the kept command is bound to the kind that was picked')
})

test('kind guards: the listed kinds and the external subset are typed predicates over the selector value', () => {
  for (const kind of AGENT_KINDS) assert.equal(isAgentKind(kind), true, kind)
  assert.equal(isAgentKind('unknown-cli'), false)
  assert.equal(isAgentKind(''), false)
  assert.equal(isExternalAgentKind('dsh-agent'), false)
  for (const kind of ['cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const) assert.equal(isExternalAgentKind(kind), true, kind)
  assert.equal(AGENT_DEFAULT_COMMANDS['claude-code'], 'claude')
  assert.equal(AGENT_DEFAULT_COMMANDS['ccb-dev'], 'ccb-dev')
  assert.equal(AGENT_DEFAULT_COMMANDS.antigravity, 'agy')
})

test('I1 · the display name of a binding is the kind\'s own name (Claude Code / CCB Dev), one locale key per kind, present in both locales', () => {
  assert.equal(agentNameOf({ kind: 'dsh-agent' }, t), 'agent.dsh-agent')
  assert.equal(agentNameOf({ kind: 'claude-code' }, t), 'agent.claude-code')
  assert.equal(agentNameOf({ kind: 'ccb-dev' }, t), 'agent.ccb-dev')
  assert.equal(agentNameOf({ kind: 'cli-acp' }, t), 'agent.cli-acp')
  for (const locale of ['zh', 'en'] as const) {
    const dictionary = DICTIONARY[locale] as Record<string, string>
    for (const kind of AGENT_KINDS) {
      for (const key of [`agent.${kind}`, `editor.backend.${kind}`, `editor.backendHint.${kind}`]) {
        assert.ok(typeof dictionary[key] === 'string' && dictionary[key]!.length > 0, `${locale}: ${key}`)
      }
    }
    // The two Claude Code kinds read apart by name in every string that names them.
    assert.match(dictionary['agent.claude-code']!, /Claude Code/)
    assert.match(dictionary['agent.ccb-dev']!, /CCB Dev/)
    assert.match(dictionary['editor.backendHint.claude-code']!, /Claude Code/)
    assert.match(dictionary['editor.backendHint.ccb-dev']!, /CCB Dev/)
    assert.match(dictionary['editor.backendHint.ccb-dev']!, /stream-json/)
    assert.doesNotMatch(dictionary['editor.backendHint.claude-code']!, /CCB/)
    assert.doesNotMatch(dictionary['editor.backendUnavailable']!, /cli-acp/, 'the unavailable hint no longer names one kind')
  }
})
