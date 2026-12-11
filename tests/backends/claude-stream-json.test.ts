/**
 * `backends/claude-stream-json` over a fake Claude Code–family CLI (I2; design 3.5): one child
 * per turn with the transport flags and the persona in `--append-system-prompt`, the stdin user
 * message and `--resume` on later turns, reply text from the assistant text blocks, a failing
 * `result`, bad-frame and frame caps, a crash with the stderr tail, cancel, the per-spawn CLI
 * token (redacted from every reason), `onSession`, the resume → fresh-session fallback, the idle
 * dispose and the one-turn-at-a-time defence.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, TurnCancelled, TurnFailed, type BackendSink, type ProgressStep } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { approvalSummaryOf, buildStreamJsonArgs, createClaudeStreamJsonBackend, joinTextBlocks, personaPrompt, resultVerdict, userArgsOf, userMessage, type ClaudeStreamJsonBackendOptions } from '../../host/backends/claude-stream-json/index.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'

const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }

function makeSink(): BackendSink & { readonly progress: ProgressStep[] } {
  const progress: ProgressStep[] = []
  return {
    progress,
    onStatus: () => undefined,
    onApproval: () => Promise.resolve('unavailable' as const),
    onProgress: async (step) => { progress.push(step) },
  }
}

function botFor(args: readonly string[], overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1', name: 'Ada', avatarColor: '#101010', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
    agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, ...args] },
    ...overrides,
  }
}

const turn = (operationId: string, body: string) => ({ operationId, trigger: { kind: 'post' as const, postId: 'p1', roomId: 'room-1' }, body, catchUp: '' })
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

function makeBackend(spawn: ReturnType<typeof createNodeSpawn>, extra: Partial<ClaudeStreamJsonBackendOptions> = {}): {
  readonly backend: ReturnType<typeof createClaudeStreamJsonBackend>
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly stderr: string[]
} {
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const stderr: string[] = []
  const backend = createClaudeStreamJsonBackend({
    spawn, readSoul: async () => SOUL, limits: LIMITS,
    log: (event, data) => { logs.push({ event, data }) },
    forwardStderr: (chunk) => { stderr.push(chunk) },
    ...extra,
  })
  return { backend, logs, stderr }
}

function recorded(spawn: ReturnType<typeof createNodeSpawn>, index: number): { readonly argv: string[]; readonly stdinLines: string[] } {
  const path = spawn.calls[index]?.spec.argv.find((_, i, all) => all[i - 1] === '--record')
  assert.ok(path !== undefined, 'the fake CLI was asked to record its argv')
  return JSON.parse(readFileSync(path, 'utf8')) as { readonly argv: string[]; readonly stdinLines: string[] }
}

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

describe('claude-stream-json · pure helpers', () => {
  it('builds the argv: user args, transport flags, persona, then --resume only when a session is known', () => {
    const dropped: string[] = []
    const args = buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--model', 'x', '--output-format', 'text', '--resume=old', '-p', '--verbose', '--', 'stray'], persona: 'PERSONA', sessionId: 'sess-1', onDrop: (flag) => { dropped.push(flag) } })
    assert.deepEqual(args, ['ccb-dev', '--model', 'x', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--append-system-prompt', 'PERSONA', '--resume', 'sess-1'])
    assert.deepEqual(dropped, ['--output-format', '--resume', '-p', '--verbose'])
    assert.deepEqual(buildStreamJsonArgs({ command: 'claude', userArgs: [], persona: 'P', sessionId: undefined }), ['claude', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--append-system-prompt', 'P'])
    assert.deepEqual(userArgsOf(['--session-id', 'abc', 'keep', '-r', 'x', '--append-system-prompt', 'y', 'also-keep']), ['keep', 'also-keep'])
  })

  it('S6 · a value that merely spells an owned flag stays with its flag (--model --print is a model name to the CLI); a spelled flag after anything else is still dropped', () => {
    const kept: Array<[string, string]> = []
    const dropped: string[] = []
    assert.deepEqual(userArgsOf(['--model', '--print', '--effort', '--verbose', '--name=--resume', 'positional', '--resume', '--session-id'], (flag) => { dropped.push(flag) }, new Set(), (flag, of) => { kept.push([flag, of]) }), ['--model', '--print', '--effort', '--verbose', '--name=--resume', 'positional'])
    assert.deepEqual(kept, [['--print', '--model'], ['--verbose', '--effort']])
    assert.deepEqual(dropped, ['--resume'], 'the value of --resume (here another flag name) goes with it')
    // A variadic flag stops at the next option, so a spelled flag after it is a flag.
    assert.deepEqual(userArgsOf(['--add-dir', '/x', '--print']), ['--add-dir', '/x'])
    assert.deepEqual(userArgsOf(['-p', '--model', '--print']), ['--model', '--print'], 'a positional after a boolean flag is still the value of what precedes it')
  })

  it('S6 · the approval summary strips bidi and zero-width characters, keeping line breaks and ZWJ', () => {
    assert.equal(approvalSummaryOf('Bash', { command: 'echo \u202Erm -rf /\u202C' }, 600), 'command: echo rm -rf /', 'a bidi override must not reorder the command a human reads')
    assert.equal(approvalSummaryOf('Bash', { command: 'a\u200bb\ufeffc\u2066d' }, 600), 'command: abcd')
    assert.equal(approvalSummaryOf('Bash', { command: 'rm -rf /', description: 'clean up' }, 600), 'command: rm -rf /\ndescription: clean up', 'the line break between fields stays')
    assert.equal(approvalSummaryOf('Bash', { command: 'ok 👩\u200d💻' }, 600), 'command: ok 👩\u200d💻', 'an emoji ZWJ sequence is written with U+200D and stays')
  })

  it('the stdin message is an SDK user message with the session id only when resuming', () => {
    const fresh = userMessage('hi', undefined)
    assert.equal(fresh.type, 'user')
    assert.equal(typeof fresh.uuid, 'string')
    assert.deepEqual(fresh.message, { role: 'user', content: 'hi' })
    assert.equal(fresh.parent_tool_use_id, null)
    assert.equal('session_id' in fresh, false)
    assert.equal(userMessage('hi', 'sess-9').session_id, 'sess-9')
  })

  it('joins text blocks, judges a result frame, and writes the persona from SOUL, memory and the CLI reach', () => {
    assert.equal(joinTextBlocks(['Part one\n', 'Part two']), 'Part one\nPart two')
    assert.equal(joinTextBlocks(['a', 'b']), 'a\n\nb')
    assert.deepEqual(resultVerdict({ subtype: 'success', is_error: false, result: 'R' }, ['T']), { kind: 'success', text: 'T' })
    assert.deepEqual(resultVerdict({ subtype: 'success', is_error: false, result: 'R' }, []), { kind: 'success', text: 'R' })
    assert.deepEqual(resultVerdict({ subtype: 'error_max_turns', is_error: true, errors: ['a', 'b'] }, []), { kind: 'failure', reason: 'error_max_turns: a | b' })
    assert.deepEqual(resultVerdict({ subtype: 'error_during_execution', is_error: true, result: 'boom' }, []), { kind: 'failure', reason: 'error_during_execution: boom' })
    assert.deepEqual(resultVerdict({ subtype: 'success', is_error: false }, []), { kind: 'failure', reason: 'success: the agent finished its turn without a text reply' })
    assert.deepEqual(resultVerdict({ subtype: 'success', is_error: false, terminal_reason: 'aborted_tools' }, ['partial']), { kind: 'cancelled', cause: 'agent aborted the turn (aborted_tools)' })
    assert.deepEqual(resultVerdict({ subtype: 'something_new', is_error: false }, ['T']), { kind: 'success', text: 'T' })

    const persona = personaPrompt({ soul: ` ${SOUL} `, memory: 'remembered fact', botName: 'Ada', botId: 'bot-1', cli: '## bot-rooms CLI\n- verb' })
    assert.ok(persona.startsWith(SOUL))
    assert.match(persona, /## Persistent memory \(MEMORY\.md[^)]*\)\nremembered fact/u)
    assert.match(persona, /member of a bot room/u)
    assert.match(persona, /item-update, worker-done, memory-write, progress, handoff-reply/u)
    assert.match(persona, /DSH_BOT_ROOMS_TOKEN/u)
    assert.ok(persona.endsWith('## bot-rooms CLI\n- verb'))
    assert.doesNotMatch(personaPrompt({ soul: '', memory: '', botName: 'Ada', botId: 'bot-1', cli: undefined }), /MEMORY\.md|bot-rooms CLI \(local/u)
  })
})

describe('claude-stream-json · turns', () => {
  it('first turn: transport flags + persona in --append-system-prompt, one user message on stdin, cwd and token in the spawn; later turns resume', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-'))
    const recordPath = join(dir, 'record.json')
    const sessions: string[] = []
    const tokens: string[] = []
    const { backend } = makeBackend(spawn, {
      readMemory: async () => 'remembered fact', cliPath: '/opt/bot-rooms/bin/bot-rooms.mjs',
      knownSession: () => undefined, onSession: (_botId, sessionId) => { sessions.push(sessionId) },
      issueToken: () => { const token = `tk-${String(tokens.length + 1).padStart(3, '0')}`; tokens.push(token); return token }, revokeToken: (token) => { assert.ok(tokens.includes(token)) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--model', 'fake-model', '--record', recordPath]), cwd: dir }, makeSink())
    assert.equal(spawn.calls.length, 0, 'open binds the bot; the first child is spawned by the first turn')

    const first = await session.deliver(turn('op-1', 'hello'), new AbortController().signal)
    assert.equal(first.text, 'Part one for hello')
    assert.equal(spawn.calls.length, 1)
    const spec = spawn.calls[0]?.spec
    assert.ok(spec !== undefined)
    assert.equal(spec.cwd, dir)
    assert.deepEqual(spec.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    assert.deepEqual(spec.argv.slice(0, 14), [process.execPath, fakeClaude, '--mode', 'echo', '--model', 'fake-model', '--record', recordPath, '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'])
    assert.equal(spec.argv[14], '--append-system-prompt')
    assert.ok(spec.argv.includes('--resume') === false, 'a bot without a stored session starts fresh')
    const persona = spec.argv[15] as string
    assert.ok(persona.includes(SOUL))
    assert.equal(spec.argv.length, 16)
    assert.match(persona, /remembered fact/u)
    assert.match(persona, /memory-write --bot-id bot-1/u)
    assert.match(persona, /handoff-reply --bot-id bot-1/u)
    assert.equal(spec.env?.[CLI_ENV.botId], 'bot-1')
    assert.equal(spec.env?.[CLI_ENV.token], 'tk-001')
    assert.equal(spec.argv.includes('tk-001'), false, 'the token travels in the env, never in the argv')
    assert.ok(spec.argv.every((arg) => !/--tools|--allowedTools|--permission-mode|--dangerously-skip-permissions|--bare/u.test(arg)), 'no tool / permission flag is ever added')

    const firstRecord = recorded(spawn, 0)
    assert.equal(firstRecord.stdinLines.length, 1)
    const message = JSON.parse(firstRecord.stdinLines[0] as string) as Record<string, unknown>
    assert.equal(message.type, 'user')
    assert.equal('session_id' in message, false)
    assert.deepEqual((message.message as { content: string }).content, 'hello')
    assert.deepEqual(sessions, ['sess-fresh-1'])

    const second = await session.deliver(turn('op-2', 'again'), new AbortController().signal)
    assert.equal(second.text, 'Part one for again')
    assert.equal(spawn.calls.length, 2, 'one child per turn')
    const secondArgv = spawn.calls[1]?.spec.argv ?? []
    const resumeAt = secondArgv.indexOf('--resume')
    assert.ok(resumeAt > 0 && secondArgv[resumeAt + 1] === 'sess-fresh-1', 'the stored session is resumed')
    assert.equal(spawn.calls[1]?.spec.env?.[CLI_ENV.token], 'tk-002', 'every child gets its own token')
    const secondRecord = recorded(spawn, 1)
    assert.equal((JSON.parse(secondRecord.stdinLines[0] as string) as { session_id: string }).session_id, 'sess-fresh-1')
    assert.deepEqual(sessions, ['sess-fresh-1'], 'the same session id is not reported twice')

    assert.deepEqual(await backend.probeReply(botFor([]), 'op-2'), { kind: 'text', text: 'Part one for again' })
    assert.deepEqual(await backend.probeReply(botFor([]), 'op-unknown'), { kind: 'unreadable' })
  })

  it('collects the root text blocks, reports tool calls as progress and ignores sub-agent frames and thinking', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const { backend } = makeBackend(spawn, { knownSession: () => undefined, onSession: (_botId, sessionId) => { sessions.push(sessionId) } })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'tool']), cwd: '/tmp' }, sink)
    const output = await session.deliver(turn('op-1', 'run it'), new AbortController().signal)
    assert.equal(output.text, 'Part one for run it\n\nafter the tool')
    await until(() => sink.progress, (steps) => steps.length >= 1, 'the tool call progress')
    assert.deepEqual(sink.progress.map((step) => step.text), ['tool: Bash'])
    // S6: a sub-agent's init frame carries a parent_tool_use_id — its session id never becomes the bot's (the next turn would resume it).
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.equal(spawn.calls[0]?.spec.argv.includes('sess-child'), false)
  })

  it('fails the turn with the CLI\'s own error text when the result frame is an error', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'fail']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && error.reason === 'error_max_turns: Reached max turns (1).')
    assert.ok(logs.some((entry) => entry.event === 'backend.result' && entry.data.isError === true))
    assert.ok(logs.some((entry) => entry.event === 'backend.exitNonZero'))
  })

  it('counts bad frames and fails the turn once the consecutive cap is spent, terminating the child', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { limits: { ...LIMITS, maxConsecutiveBadFrames: 4 } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'bad:3']), cwd: '/tmp' }, makeSink())
    // Three bad lines in a row are under the cap: the turn still settles on the result frame.
    assert.equal((await session.deliver(turn('op-1', 'x'), new AbortController().signal)).text, 'Part one for x')
    assert.equal(logs.filter((entry) => entry.event === 'backend.badFrame').length, 3)
    const failing = await backend.open({ bot: botFor(['--mode', 'bad:12']), cwd: '/tmp' }, makeSink())
    await assert.rejects(failing.deliver(turn('op-2', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /4 consecutive bad stream-json frames: (unparseable JSON|a frame is not a JSON object)/u.test(error.reason))
    assert.ok((spawn.calls[1]?.terminates ?? 0) >= 1, 'the child is terminated once the cap is spent')
  })

  it('caps the frames per turn', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { limits: { ...LIMITS, maxFramesPerTurn: 2 } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /frame budget exceeded \(2 frames\)/u.test(error.reason))
  })

  it('a crash without a result frame fails the turn with the exit status and the stderr tail', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, stderr } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'crash']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && error.reason === 'claude stream-json exited code 3 without a result frame: Error: something exploded\n    at boot (cli.ts:1)')
    assert.equal(stderr.join(''), 'Error: something exploded\n    at boot (cli.ts:1)\n', 'stderr is forwarded the way an inherited stderr would reach the console')
    const afterInit = await backend.open({ bot: botFor(['--mode', 'crash-after-init']), cwd: '/tmp' }, makeSink())
    await assert.rejects(afterInit.deliver(turn('op-2', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /exited code 3 without a result frame: Error: died after init/u.test(error.reason))
  })

  it('a missing executable fails the turn with the spawn error text', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor([], { agent: { kind: 'claude-code', command: '/nonexistent/claude', args: [] } }), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /spawning \/nonexistent\/claude failed: .*ENOENT/u.test(error.reason))
  })

  it('cancels the turn on abort, terminates the child and reports the cause', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, makeSink())
    const controller = new AbortController()
    const running = session.deliver(turn('op-1', 'x'), controller.signal)
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    await sleep(300)
    controller.abort('stopped by the human')
    await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'stopped by the human')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the child is terminated')
    await until(() => spawn.calls[0]?.child.exitCode ?? spawn.calls[0]?.child.signalCode, (status) => status !== null, 'the child to exit')
  })

  it('cancel() on the session aborts the in-flight turn', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, makeSink())
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    await sleep(300)
    await session.cancel('cancel verb')
    await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'cancel verb')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1)
  })

  it('runs one turn at a time per bot and reports the second as a failure', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, makeSink())
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    await assert.rejects(session.deliver(turn('op-2', 'y'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /another turn of bot bot-1 is already running on the ccb-dev backend/u.test(error.reason))
    await session.cancel('done')
    await running.catch(() => undefined)
  })

  it('a control_request on stdout is logged and never answered with an allow', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const recordPath = join(mkdtempSync(join(tmpdir(), 'br-stream-json-')), 'record.json')
    const session = await backend.open({ bot: botFor(['--mode', 'control', '--record', recordPath]), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(output.text, 'done anyway', 'with no assistant text block the result frame\'s own text is the reply')
    assert.ok(logs.some((entry) => entry.event === 'backend.controlRequest' && entry.data.subtype === 'can_use_tool'))
    assert.equal(recorded(spawn, 0).stdinLines.length, 1, 'nothing but the user message is ever written to the child')
  })
})

describe('claude-stream-json · sessions, tokens, lifecycle', () => {
  it('resumes a stored session on the very first turn (knownSession)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { knownSession: () => 'sess-stored' })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.equal(argv[argv.indexOf('--resume') + 1], 'sess-stored')
  })

  it('falls back to a fresh session when the stored transcript is gone, and reports the new id', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const { backend, logs } = makeBackend(spawn, { knownSession: () => 'sess-gone', onSession: (_botId, sessionId) => { sessions.push(sessionId) } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'resume-miss']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(output.text, 'Part one for x')
    assert.equal(spawn.calls.length, 2, 'the turn ran twice: the failed resume, then a fresh session')
    assert.equal(spawn.calls[0]?.spec.argv.includes('--resume'), true)
    assert.equal(spawn.calls[1]?.spec.argv.includes('--resume'), false)
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.ok(logs.some((entry) => entry.event === 'backend.resumeFallback'))
  })

  it('other failures of a resumed turn are not mistaken for a missing transcript', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { knownSession: () => 'sess-gone' })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'fail']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && error.reason.startsWith('error_max_turns'))
    assert.equal(spawn.calls.length, 1)
  })

  it('the CLI token never reaches a reason, a log line or the console, even when the agent prints it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    let minted = ''
    const { backend, logs, stderr } = makeBackend(spawn, { issueToken: () => { minted = 'MINTED-SENTINEL-0'; return minted }, revokeToken: () => undefined })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'leak-token']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => {
      assert.ok(error instanceof TurnFailed)
      assert.match(error.reason, /exited code 2 without a result frame: config failed, token is \[token\]/u)
      assert.equal(error.reason.includes(minted), false)
      return true
    })
    assert.equal(stderr.join('').includes(minted), false)
    assert.equal(JSON.stringify(logs).includes(minted), false)
  })

  it('S6 · the token is replaced in a successful reply (it becomes a persisted room post) and in the probe reply', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs, stderr } = makeBackend(spawn, { issueToken: () => 'MINTED-SENTINEL-0', revokeToken: () => undefined })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'leak-text']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(output.text, 'the token is [token], here is the reply')
    const probe = await backend.probeReply(botFor([]), 'op-1')
    assert.deepEqual(probe, { kind: 'text', text: 'the token is [token], here is the reply' }, 'the probe reply is the redacted post text')
    assert.equal(JSON.stringify(logs).includes('MINTED'), false)
    assert.equal(stderr.join('').includes('MINTED'), false)
    const aborting = await backend.open({ bot: botFor(['--mode', 'abort-token']), cwd: '/tmp' }, makeSink())
    await assert.rejects(aborting.deliver(turn('op-2', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnCancelled && error.cause === 'agent aborted the turn (aborted by [token])')
  })

  it('S6 · stderr is redacted per line: a token split across two chunks never reaches the console whole', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, stderr } = makeBackend(spawn, { issueToken: () => 'MINTED-SENTINEL-0', revokeToken: () => undefined })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'leak-token-split']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && error.reason === 'claude stream-json exited code 2 without a result frame: boot\nconfig failed, token is [token]')
    // One forwarded entry per line: the complete first line, then the second line joined from its two pieces before the replace.
    assert.deepEqual(stderr, ['boot\n', 'config failed, token is [token]\n'])
    assert.equal(JSON.stringify(stderr).includes('MINTED'), false)
  })

  it('drops a transport-owned flag the person wrote in the agent args and logs it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--output-format', 'text', '--resume', 'someone-elses-session']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.equal(argv.filter((arg) => arg === '--output-format').length, 1)
    assert.equal(argv.includes('someone-elses-session'), false)
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.ownedFlagDropped').map((entry) => entry.data.flag), ['--output-format', '--resume'])
  })

  it('refuses a bot of another kind, an empty command, a missing spawn and a missing cwd with BackendOpenError', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    await assert.rejects(backend.open({ bot: botFor([], { agent: { kind: 'cli-acp', command: 'x', args: [] } }), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /is not a claude-code \/ ccb-dev bot/u.test(error.message))
    await assert.rejects(backend.open({ bot: botFor([], { agent: { kind: 'dsh-agent' } }), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config')
    await assert.rejects(backend.open({ bot: botFor([], { agent: { kind: 'ccb-dev', command: '  ', args: [] } }), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /empty ccb-dev command/u.test(error.message))
    await assert.rejects(backend.open({ bot: botFor([]), cwd: undefined }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /no working directory/u.test(error.message))
    const noFactory = createClaudeStreamJsonBackend({ readSoul: async () => SOUL })
    await assert.rejects(noFactory.open({ bot: botFor([]), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory')
    await assert.rejects(backend.openWorker({ bot: botFor([]), cwd: '/tmp' }, { worktreePath: '/tmp', task: 't', sink: makeSink() }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && error.message.includes('claude stream-json workers are not supported yet'))
  })

  it('a backend bound to one kind refuses the other kind', async () => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { kind: 'claude-code' })
    await assert.rejects(backend.open({ bot: botFor([]), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /is not a claude-code bot/u.test(error.message))
    const session = await backend.open({ bot: botFor([], { agent: { kind: 'claude-code', command: process.execPath, args: [fakeClaude, '--mode', 'echo'] } }), cwd: '/tmp' }, makeSink())
    assert.equal((await session.deliver(turn('op-1', 'x'), new AbortController().signal)).text, 'Part one for x')
  })

  it('idle-disposes an idle binding, postpones while the bot has pending turns, and the next turn opens a new binding', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    let pending = false
    let stored: string | undefined
    const { backend, logs } = makeBackend(spawn, {
      limits: { ...LIMITS, idleDisposeMs: 80, idleRecheckMs: 40 }, hasPending: () => pending,
      // The host's `backends` row: written by onSession, read back by knownSession.
      knownSession: () => stored, onSession: (_botId, sessionId) => { stored = sessionId },
    })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    pending = true
    await sleep(150)
    assert.equal(logs.some((entry) => entry.event === 'backend.idleDispose'), false, 'pending work postpones the idle dispose')
    pending = false
    await until(() => logs.some((entry) => entry.event === 'backend.idleDispose'), (done) => done, 'the idle dispose')
    assert.ok(logs.some((entry) => entry.event === 'backend.closed' && entry.data.clean === true))
    // The cached session still works: the next turn rebuilds the binding (and resumes the stored session).
    const again = await session.deliver(turn('op-2', 'y'), new AbortController().signal)
    assert.equal(again.text, 'Part one for y')
    const argv = spawn.calls[1]?.spec.argv ?? []
    assert.equal(argv[argv.indexOf('--resume') + 1], 'sess-fresh-1')
  })

  it('dispose() ends an in-flight turn as cancelled, terminates the child and revokes its token', async () => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    const { backend } = makeBackend(spawn, { issueToken: () => 'tk-dispose', revokeToken: (token) => { revoked.push(token) } })
    const session = await backend.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, makeSink())
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    await sleep(200)
    await backend.dispose()
    await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'plugin disposed')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1)
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token revocation')
    await assert.rejects(session.deliver(turn('op-2', 'y'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /is disposed/u.test(error.reason))
  })
})
