/**
 * `backends/claude-stream-json` over a fake Claude Code–family CLI (I2; design 3.5): one child
 * per turn with the transport flags and the persona in `--append-system-prompt`, the stdin user
 * message and `--resume` on later turns, reply text from the assistant text blocks, a failing
 * `result`, bad-frame and frame caps, a crash with the stderr tail, cancel, the per-spawn CLI
 * token (redacted from every reason), `onSession`, the resume → fresh-session fallback, the idle
 * dispose and the one-turn-at-a-time defence.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, TurnCancelled, TurnFailed, type BackendSink, type ProgressStep, type TurnActivityEvent } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { approvalSummaryOf, buildStreamJsonArgs, CLAUDE_STREAM_JSON_LIMITS, createClaudeStreamJsonBackend, createProgressCoalescer, cutProgressText, denialLine, joinTextBlocks, personaPrompt, progressByteBudget, resultVerdict, userArgsOf, userMessage, workerProgressLines, workerPrompt, workerVerdict, type ClaudeStreamJsonBackendOptions } from '../../host/backends/claude-stream-json/index.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'

const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }

function makeSink(): BackendSink & { readonly progress: ProgressStep[]; readonly activity: TurnActivityEvent[] } {
  const progress: ProgressStep[] = []
  const activity: TurnActivityEvent[] = []
  return {
    progress, activity,
    onStatus: () => undefined,
    onApproval: () => Promise.resolve('unavailable' as const),
    onProgress: async (step) => { progress.push(step) },
    onActivity: (event) => { activity.push(event) },
  }
}

/** The ring events of a sink's activity (heartbeats are every frame; the lines are what the tests pair up). */
const linesOf = (activity: readonly TurnActivityEvent[]): TurnActivityEvent[] => activity.filter((event) => event.type !== 'heartbeat')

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
    assert.match(persona, /system has already opened a work item/u)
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
      knownSession: () => undefined, onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) },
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

  it('collects the root text blocks, reports the tool call as a tool-start activity (not progress) and ignores sub-agent frames and thinking', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const { backend } = makeBackend(spawn, { knownSession: () => undefined, onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) } })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'tool']), cwd: '/tmp' }, sink)
    const output = await session.deliver(turn('op-1', 'run it'), new AbortController().signal)
    assert.equal(output.text, 'Part one for run it\n\nafter the tool')
    // Design 008 K9: the turn path reports the call through `onActivity` with its recognisable input; `onProgress` is the worker card's channel alone.
    assert.deepEqual(linesOf(sink.activity), [{ type: 'tool-start', callId: 'toolu_1', name: 'Bash', detail: 'echo hi' }])
    assert.deepEqual(sink.progress, [], 'the turn path no longer reports progress steps')
    // S6: a sub-agent's init frame carries a parent_tool_use_id — its session id never becomes the bot's (the next turn would resume it).
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.equal(spawn.calls[0]?.spec.argv.includes('sess-child'), false)
  })

  it('design 008 S4 · pairs every tool_use with its tool_result (a failed result fails the line), every frame is a heartbeat, a sub-agent tool_use is a heartbeat only, and the token is redacted before the detail cut', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { knownSession: () => undefined, issueToken: () => 'tk-001' })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'tool-pair']), cwd: '/tmp' }, sink)
    assert.equal((await session.deliver(turn('op-1', 'run it'), new AbortController().signal)).text, 'Part one for run it')
    assert.deepEqual(linesOf(sink.activity), [
      { type: 'tool-start', callId: 'toolu_1', name: 'Read', detail: 'src/app/index.ts' },
      { type: 'tool-end', callId: 'toolu_1', outcome: 'done' },
      // The command is 127 code units raw: redacted first (whole token → 128 units), then cut at 120, so the placeholder is what gets cut
      // ('[toke'); a cut-first line would keep the raw token's head 'tk-00' and the redactor could no longer match it.
      { type: 'tool-start', callId: 'toolu_2', name: 'Bash', detail: `${'a'.repeat(115)}[toke` },
      { type: 'tool-end', callId: 'toolu_2', outcome: 'failed' },
      { type: 'tool-start', callId: 'toolu_3', name: 'Bash', detail: 'echo [token] done' },
      { type: 'tool-end', callId: 'toolu_3', outcome: 'done' },
    ])
    assert.equal(JSON.stringify(sink.activity).includes('tk-001'), false, 'the CLI token never reaches the sink')
    assert.equal(sink.activity.filter((event) => event.type === 'heartbeat').length, 10, 'one heartbeat per readable frame: init, six tool frames, the sub-agent frame, the text, the result')
    assert.equal(sink.activity.some((event) => event.type === 'tool-start' && event.callId === 'toolu_sub'), false, 'a sub-agent tool_use never opens a line')
    assert.deepEqual(sink.progress, [])
  })

  it('design 008 S4 · a sink without onActivity (an old sink, a test double) changes nothing about the turn', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { knownSession: () => undefined })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'tool-pair']), cwd: '/tmp' }, { onStatus: () => undefined, onApproval: () => Promise.resolve('unavailable' as const), onProgress: async () => undefined })
    assert.equal((await session.deliver(turn('op-1', 'run it'), new AbortController().signal)).text, 'Part one for run it')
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

  it('design 004 §4.2 (K4): an init frame the CLI prints only after the abort (a graceful SIGTERM handler flushing late) is read but never reported through onSession — the host is closing that session, the next turn must not resume it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const { backend, logs } = makeBackend(spawn, { knownSession: () => undefined, onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'late-init']), cwd: '/tmp' }, makeSink())
    const controller = new AbortController()
    const running = session.deliver(turn('op-1', 'x'), controller.signal)
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    // The child is up with its SIGTERM handler installed (node's own boot) and has printed nothing.
    await sleep(300)
    controller.abort('history cleared')
    await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'history cleared')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the child is terminated')
    // The frames did arrive — after the abort — and the read loop saw them: the test is not vacuous.
    await until(() => logs.some((entry) => entry.event === 'backend.result'), (seen) => seen, 'the result frame the CLI flushed after the abort')
    await until(() => spawn.calls[0]?.child.exitCode ?? spawn.calls[0]?.child.signalCode, (status) => status !== null, 'the child to exit')
    assert.deepEqual(sessions, [], 'the late init frame never became the stored session id')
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
    const { backend, logs } = makeBackend(spawn, { knownSession: () => 'sess-gone', onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) } })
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
    await assert.rejects(backend.openWorker({ bot: botFor([]), cwd: '/tmp' }, { worktreePath: '/tmp', task: 't', sink: makeSink() }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /worker needs its dispatch id/u.test(error.message))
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
      knownSession: () => stored, onSession: (_botId, _roomId, sessionId) => { stored = sessionId },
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

  it('S4 · disposeBot ends the bot\'s in-flight turn as cancelled, terminates its child and revokes its token; another bot\'s turn keeps running; an unknown bot is a no-op', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    let issued = 0
    const { backend, logs } = makeBackend(spawn, { limits: { ...LIMITS, idleDisposeMs: 100 }, issueToken: () => `tk-${String(++issued)}`, revokeToken: (token) => { revoked.push(token) } })
    t.after(() => backend.dispose())
    const mine = await backend.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, makeSink())
    const theirs = await backend.open({ bot: botFor(['--mode', 'hang'], { id: 'bot-2' }), cwd: '/tmp' }, makeSink())
    const running = mine.deliver(turn('op-1', 'x'), new AbortController().signal)
    const kept = theirs.deliver(turn('op-1', 'y'), new AbortController().signal)
    // Both rejections are asserted or ended by the unload; handlers here keep them from surfacing as unhandled in between.
    void running.catch(() => undefined)
    void kept.catch(() => undefined)
    await until(() => spawn.calls.length, (count) => count === 2, 'both spawns')
    await sleep(200)

    await backend.disposeBot('bot-unknown')
    assert.ok(spawn.calls.every((call) => call.terminates === 0), 'a bot the adapter holds nothing of: nothing is touched')
    assert.deepEqual(revoked, [])

    await backend.disposeBot('bot-1')
    await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'bot removed')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the bot\'s child was terminated')
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token of the gone child')
    assert.equal(revoked[0], 'tk-1')
    assert.equal(spawn.calls[1]?.child.exitCode, null, 'another bot\'s child keeps running')
    assert.equal(spawn.calls[1]?.terminates, 0)
    assert.equal(logs.filter((entry) => entry.event === 'backend.closed' && entry.data.botId === 'bot-1').length, 1)
    // Nothing left of the bot: a second call is a no-op (the next turn, were it allowed, would open a fresh binding — D3 is the turns module's gate).
    await backend.disposeBot('bot-1')
    assert.equal(logs.filter((entry) => entry.event === 'backend.closed' && entry.data.botId === 'bot-1').length, 1)

    // An idle binding (its child exited by itself after the turn) leaves the table with its timer: no idle dispose fires later.
    const idle = await backend.open({ bot: botFor(['--mode', 'echo'], { id: 'bot-3' }), cwd: '/tmp' }, makeSink())
    await idle.deliver(turn('op-3', 'z'), new AbortController().signal)
    await backend.disposeBot('bot-3')
    assert.ok(logs.some((entry) => entry.event === 'backend.closed' && entry.data.botId === 'bot-3' && entry.data.clean === true))
    await sleep(250)
    assert.equal(logs.some((entry) => entry.event === 'backend.idleDispose' && entry.data.botId === 'bot-3'), false)
  })
})

/* -------------------------------------------------------------------- workers (I · workers): one long print-mode turn per dispatch */

interface WorkerSink extends BackendSink {
  readonly statuses: Array<{ readonly kind: string; readonly reason?: string }>
  readonly progress: ProgressStep[]
}

function workerSink(): WorkerSink {
  const sink = {
    statuses: [] as Array<{ readonly kind: string; readonly reason?: string }>,
    progress: [] as ProgressStep[],
    onStatus: (state: Parameters<BackendSink['onStatus']>[0]): void => { sink.statuses.push(state) },
    onApproval: () => Promise.resolve('unavailable' as const),
    onProgress: async (step: ProgressStep): Promise<void> => { sink.progress.push(step) },
  }
  return sink
}

const workerInput = (worktreePath: string, sink: BackendSink, task = 'make the tests green') => ({ worktreePath, task, dispatchId: 'disp_1', sink })
/** The `describe` reports once; the run is over when it did (or was cancelled — then never). */
const statusOf = (sink: WorkerSink): Promise<Array<{ readonly kind: string; readonly reason?: string }>> => until(() => sink.statuses, (all) => all.length > 0, 'the worker status')
const WORKER_LIMITS = { ...LIMITS, workerProgressMinIntervalMs: 400 }

describe('claude-stream-json · workers', () => {
  it('pure helpers: the worker prompt (bot name as the persona, no questions but permission cards on the dispatch, the CLI verbs with the dispatch id, no task), progress lines and the run verdict', () => {
    const prompt = workerPrompt({ botName: 'Ada', worktreePath: '/repo/.agents/worktrees/bot-rooms-disp_1', cliPath: '/pkg/bin/bot-rooms.mjs', dispatchId: 'disp_1' })
    assert.match(prompt, /^You are "Ada"/u)
    assert.match(prompt, /cannot ask the human any question/u)
    assert.match(prompt, /do not use AskUserQuestion \(it is denied\)/u)
    assert.match(prompt, /approval card on your dispatch/u, 'B: a worker\'s permission request does reach the room')
    assert.doesNotMatch(prompt, /never reaches the room/u)
    assert.match(prompt, /\/repo\/\.agents\/worktrees\/bot-rooms-disp_1/u)
    assert.match(prompt, /progress --dispatch-id disp_1/u)
    assert.match(prompt, /worker-done --dispatch-id disp_1/u)
    assert.match(prompt, /DSH_BOT_ROOMS_TOKEN/u)
    assert.doesNotMatch(prompt, /system has already opened a work item|item-update|memory-write|handoff-reply/u, 'a worker is not the bot: no bot verbs')
    assert.doesNotMatch(prompt, /MARLO|make the tests green/u, 'the task travels as the stdin message, not in the system prompt')
    assert.doesNotMatch(prompt, /SOUL|MEMORY/u)
    assert.match(workerPrompt({ botName: 'Ada', worktreePath: '/w', cliPath: undefined, dispatchId: 'disp_1' }), /final reply/u, 'without the CLI path the worker reports in its final text')

    const lines = workerProgressLines({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Bash', input: { command: 'git status', description: 'x' } },
      { type: 'tool_use', name: 'Write', input: { file_path: '/wt/a.txt', content: 'ok' } },
      { type: 'tool_use', name: '', input: {} },
      { type: 'thinking', thinking: 'not shown' },
      { type: 'text', text: '  I will\ncommit now\u202E  ' },
    ] } }, 600)
    assert.deepEqual(lines, ['tool: Bash · git status', 'tool: Write · /wt/a.txt', 'tool: other', 'I will commit now'])
    assert.deepEqual(workerProgressLines({ type: 'assistant', parent_tool_use_id: 'toolu_3', message: { content: [{ type: 'text', text: 'inner' }, { type: 'tool_use', name: 'Read', input: { file_path: '/wt/b' } }] } }), ['sub-agent: inner', 'sub-agent tool: Read · /wt/b'])
    assert.deepEqual(workerProgressLines({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'permissions not granted' }, { type: 'tool_result', tool_use_id: 'u', is_error: false, content: 'fine' }] } }), ['tool error: permissions not granted'])
    assert.deepEqual(workerProgressLines({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: [{ type: 'text', text: 'blocked' }] }], parent_tool_use_id: 'toolu_3' }, parent_tool_use_id: 'toolu_3' }), ['sub-agent tool error: blocked'])
    assert.deepEqual(workerProgressLines({ type: 'control_request', request: { subtype: 'can_use_tool' } }), ['permission request received (not answered by the room)'])
    assert.deepEqual(workerProgressLines({ type: 'system', subtype: 'init' }), [])
    assert.equal(workerProgressLines({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(1_000) }] } })[0]?.length, 600)
    assert.equal(denialLine({ permission_denials: [{ tool_name: 'Write' }, { tool_name: 'Bash' }, { tool_name: 'Write' }] }), 'permission refused by the CLI before the room was asked: Write ×2, Bash ×1')
    assert.equal(denialLine({ permission_denials: [] }), undefined)

    assert.deepEqual(workerVerdict({ subtype: 'success', is_error: false }, { exitCode: 0, signal: null }), { kind: 'idle' })
    assert.deepEqual(workerVerdict({ subtype: 'success', is_error: false }, undefined), { kind: 'idle' }, 'frames in, child lingers: the result stands')
    assert.deepEqual(workerVerdict({ subtype: 'success', is_error: false }, { exitCode: 2, signal: null }), { kind: 'error', reason: 'claude stream-json exited code 2 after its result frame' })
    assert.deepEqual(workerVerdict({ subtype: 'error_max_turns', is_error: true, errors: ['Reached max turns (1).'] }, { exitCode: 1, signal: null }), { kind: 'error', reason: 'error_max_turns: Reached max turns (1).' })
    assert.deepEqual(workerVerdict({ terminal_reason: 'aborted_tools' }, { exitCode: 0, signal: null }), { kind: 'error', reason: 'agent aborted the run (aborted_tools)' })
  })

  it('the progress coalescer merges lines within the interval into one cut step, keeps the order, caps the steps and the bytes and survives a rejecting sink', async () => {
    const steps: ProgressStep[] = []
    const dropped: string[] = []
    const coalescer = createProgressCoalescer({
      emit: async (step) => { if (step.text.startsWith('boom')) throw new Error('AlreadyReported'); steps.push(step) },
      minIntervalMs: 60, maxChars: 40, maxSteps: 3, maxBytes: 10_000, onDropped: (reason) => { dropped.push(reason) },
    })
    coalescer.push('a'); coalescer.push('b'); coalescer.push('c'.repeat(100))
    assert.equal(steps.length, 0, 'nothing is emitted before the interval')
    await coalescer.flush()
    assert.equal(steps.length, 1)
    assert.deepEqual(steps[0]?.text.split('\n').slice(0, 2), ['a', 'b'])
    assert.equal(steps[0]?.text.length, 40, 'a step is cut to maxChars')
    assert.ok((steps[0]?.text ?? '').endsWith('…'))
    coalescer.push('boom')
    await coalescer.flush()
    coalescer.push('d')
    await coalescer.flush()
    assert.deepEqual(steps.map((step) => step.text), [`${'a\nb\n'}${'c'.repeat(35)}…`, 'd'], 'a rejecting sink drops that step only; the steps after it still go, in order')
    assert.match(dropped[0] ?? '', /progress sink rejected a step: AlreadyReported/u)
    coalescer.push('e')
    await coalescer.flush()
    assert.equal(coalescer.steps, 3, 'three steps were written (the one the sink rejected still counts)')
    assert.equal(steps.length, 2, 'past maxSteps the rest is dropped')
    assert.equal(dropped.length, 2)
    assert.match(dropped[1] ?? '', /more than 3 progress steps/u)
    coalescer.push('f')
    assert.equal(dropped.length, 2, 'the cap is logged once')
    await sleep(80)
    assert.equal(steps.length, 2)

    // The byte budget counts every step as the card's JSON: CJK text (3 bytes a character) is cut to the bytes still free, then dropped.
    const cjk: ProgressStep[] = []
    const cjkDropped: string[] = []
    const bytes = createProgressCoalescer({
      emit: async (step) => { cjk.push(step) }, minIntervalMs: 60, maxChars: 600, maxSteps: 200, maxBytes: 100, onDropped: (reason) => { cjkDropped.push(reason) },
    })
    bytes.push('进度'.repeat(20))
    await bytes.flush()
    assert.equal(cjk.length, 1)
    assert.ok(cjk[0]?.text.endsWith('…'))
    assert.ok(Buffer.byteLength(JSON.stringify(cjk[0]), 'utf8') + 1 <= 100, `the step fits the byte budget: ${String(Buffer.byteLength(JSON.stringify(cjk[0]), 'utf8'))}`)
    bytes.push('more')
    await bytes.flush()
    assert.equal(cjk.length, 1, 'past maxBytes the rest is dropped')
    assert.equal(cjkDropped.length, 1)
    assert.match(cjkDropped[0] ?? '', /reached 100 bytes/u)
    assert.equal(cutProgressText('abcdef', 3, 100), 'ab…')
    assert.equal(cutProgressText('进度进度进度', 600, 10), '进度…')
    assert.equal(cutProgressText('short', 600, 100), 'short')

    const budget = progressByteBudget('make the tests green')
    assert.equal(budget, CLAUDE_STREAM_JSON_LIMITS.maxProgressBytesPerWorker, 'a short task leaves the full step budget')
    assert.ok(progressByteBudget('任'.repeat(8_000)) < budget && progressByteBudget('任'.repeat(8_000)) >= 4 * 1024, 'a task that nearly fills a post leaves the floor')
    assert.equal(progressByteBudget('任'.repeat(16_000)), 4 * 1024, 'never below the floor')
  })

  it('one long turn in the worktree: argv (cwd = worktree, no prompt channel / permission / resume flags, the worker prompt), the task on stdin, merged progress, result → onStatus(idle), the token bound to the dispatch and revoked', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const worktree = mkdtempSync(join(tmpdir(), 'br-stream-json-worker-'))
    const recordPath = join(worktree, 'record.json')
    const minted: Array<{ readonly botId: string; readonly dispatchId: string | undefined }> = []
    const revoked: string[] = []
    const { backend, logs } = makeBackend(spawn, {
      limits: WORKER_LIMITS, cliPath: '/opt/bot-rooms/bin/bot-rooms.mjs',
      issueToken: (identity) => { minted.push(identity); return 'tk-worker-1' }, revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = workerSink()
    const session = await backend.openWorker({ bot: botFor(['--mode', 'w-tools', '--model', 'fake-model', '--resume', 'someone-elses-session', '--record', recordPath]), cwd: '/tmp/elsewhere' }, workerInput(worktree, sink))
    assert.equal(spawn.calls.length, 1, 'the worker child is spawned by openWorker (there is no deliver)')
    const spec = spawn.calls[0]?.spec
    assert.ok(spec !== undefined)
    assert.equal(spec.cwd, worktree, 'the worker runs in the worktree, not in the bot cwd')
    assert.deepEqual(spec.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    assert.deepEqual(spec.argv.slice(0, 12), [process.execPath, fakeClaude, '--mode', 'w-tools', '--model', 'fake-model', '--record', recordPath, '--print', '--output-format', 'stream-json', '--verbose'])
    assert.equal(spec.argv[12], '--input-format')
    assert.equal(spec.argv[13], 'stream-json')
    assert.equal(spec.argv[14], '--append-system-prompt')
    assert.equal(spec.argv.length, 16, 'nothing follows the persona: no --resume; no prompt channel here (no CLI url wired) and no permission setting')
    const persona = spec.argv[15] as string
    assert.match(persona, /^You are "Ada"/u)
    assert.match(persona, /cannot ask the human any question/u)
    assert.match(persona, /approval card on your dispatch/u)
    assert.match(persona, /progress --dispatch-id disp_1 --text/u)
    assert.match(persona, /worker-done --dispatch-id disp_1 --subject/u)
    assert.ok(spec.argv.every((arg) => !/--resume|--mcp-config|--permission-prompt-tool|--permission-mode|--dangerously-skip-permissions|--allowedTools|--tools|--bare/u.test(arg)), 'no resume, no prompt channel without a CLI url, no permission flag without a setting')
    assert.equal(spec.argv.includes('someone-elses-session'), false, "a worker never resumes anyone's session")
    assert.equal(spec.env?.[CLI_ENV.botId], 'bot-1')
    assert.equal(spec.env?.[CLI_ENV.dispatchId], 'disp_1')
    assert.equal(spec.env?.[CLI_ENV.token], 'tk-worker-1')
    assert.ok(spec.argv.every((arg) => !arg.includes('tk-worker-1')), 'the token travels in the env, never in the argv')
    assert.deepEqual(minted, [{ botId: 'bot-1', dispatchId: 'disp_1' }], 'the CLI token is minted for exactly this dispatch, so worker-done cannot be called for another one')

    assert.deepEqual(await statusOf(sink), [{ kind: 'idle' }], 'the result frame ended the run without a report → idle (host/dispatch turns it into F14 unknown)')
    // The fake writes its record when its stdin closes; it exists once the run ended.
    const record = JSON.parse(readFileSync(recordPath, 'utf8')) as { readonly argv: string[]; readonly stdinLines: string[]; readonly cwd: string }
    // `process.cwd()` of the child is the real path (/var → /private/var on macOS).
    assert.equal(record.cwd, realpathSync(worktree))
    assert.equal(record.stdinLines.length, 1, 'the task is the one stdin message')
    const message = JSON.parse(record.stdinLines[0] as string) as Record<string, unknown>
    assert.equal(message.type, 'user')
    assert.equal('session_id' in message, false, 'a worker session is never resumed')
    assert.equal((message.message as { content: string }).content, 'make the tests green')
    assert.ok(!record.stdinLines[0]?.includes('tk-worker-1'))
    await until(() => sink.progress, (all) => all.length >= 2, 'both merged progress steps')
    await sleep(50)
    assert.deepEqual(sink.progress.map((step) => step.text.split('\n')), [
      ['tool: Write · /wt/notes/worker.txt', 'tool error: permissions not granted', 'tool: Bash · mkdir -p notes && printf ok > notes/worker.txt', 'tool: Bash · git add notes/worker.txt && git commit -m "Add notes/worker.txt"', 'sub-agent: INNER sub-agent narration (reversed)'],
      ['tool: Bash · git status', 'permission refused by the CLI before the room was asked: Write ×1'],
    ], 'frames within one interval are one card step; a later frame starts the next; bidi characters are removed')
    assert.ok(sink.progress.every((step) => step.text.length <= 600))
    assert.ok(logs.some((entry) => entry.event === 'worker.open' && entry.data.dispatchId === 'disp_1'))
    assert.ok(logs.some((entry) => entry.event === 'backend.result' && entry.data.isError === false))
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token is revoked when the child exits')
    assert.deepEqual(revoked, ['tk-worker-1'])
    await session.cancel('test done')
    assert.deepEqual(sink.statuses, [{ kind: 'idle' }], 'a cancel after the run ended changes nothing')
    assert.equal(spawn.calls[0]?.terminates ?? 0, 0, 'a run that ended by itself is not terminated')
  })

  it('a crash without a result → onStatus(error) with the exit status and the stderr tail; an error result and a non-zero exit after a result → the CLI\'s own text; nothing lingers', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, stderr } = makeBackend(spawn, { limits: WORKER_LIMITS })
    t.after(() => backend.dispose())
    const crashed = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-crash']), cwd: undefined }, workerInput('/tmp', crashed))
    assert.deepEqual(await statusOf(crashed), [{ kind: 'error', reason: 'claude stream-json exited code 3 without a result frame: Error: worker exploded\n    at boot (cli.ts:7)' }])
    assert.equal(stderr.join(''), 'Error: worker exploded\n    at boot (cli.ts:7)\n', 'the stderr reaches the console as it would with an inherited stderr')
    const failed = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-fail']), cwd: undefined }, workerInput('/tmp', failed, 'x'))
    assert.deepEqual(await statusOf(failed), [{ kind: 'error', reason: 'error_max_turns: Reached max turns (1).' }])
    const nonZero = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-exit-nonzero']), cwd: undefined }, workerInput('/tmp', nonZero, 'x'))
    assert.deepEqual(await statusOf(nonZero), [{ kind: 'error', reason: 'claude stream-json exited code 2 after its result frame' }])
    assert.equal(nonZero.progress.length, 1, 'the progress before the exit was still reported')
    await until(() => (spawn.calls.map((call) => call.child.exitCode ?? call.child.signalCode)), (codes) => codes.every((code) => code !== null), 'every worker child to be gone')
  })

  it('a missing executable: the seam answers asynchronously, so the run reports the spawn error on the sink and the child\'s token is revoked exactly once', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    const { backend, logs } = makeBackend(spawn, { issueToken: () => 'tk-worker-missing', revokeToken: (token) => { revoked.push(token) } })
    t.after(() => backend.dispose())
    const sink = workerSink()
    await backend.openWorker({ bot: botFor([], { agent: { kind: 'claude-code', command: '/nonexistent/claude', args: [] } }), cwd: undefined }, workerInput('/tmp', sink))
    assert.deepEqual(await statusOf(sink), [{ kind: 'error', reason: 'spawning /nonexistent/claude failed: spawn /nonexistent/claude ENOENT' }])
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token of a child that never ran is revoked')
    assert.equal(revoked.length, 1)
    assert.ok(logs.some((entry) => entry.event === 'worker.failed'), 'the spawn failure is logged as the run\'s failure')
    assert.equal(JSON.stringify(logs).includes('tk-worker-missing'), false)
  })

  it('a spawn seam that throws synchronously fails the open with BackendOpenError(spawn, retryable) and the token is revoked before', async (t: TestContext) => {
    const revoked: string[] = []
    const backend = createClaudeStreamJsonBackend({
      spawn: () => { throw new Error('spawn refused by the host policy') },
      readSoul: async () => SOUL, limits: WORKER_LIMITS,
      issueToken: () => 'tk-worker-thrown', revokeToken: (token) => { revoked.push(token) }, log: () => undefined, forwardStderr: () => undefined,
    })
    t.after(() => backend.dispose())
    await assert.rejects(
      backend.openWorker({ bot: botFor([]), cwd: undefined }, workerInput('/tmp', workerSink())),
      (error: unknown) => error instanceof BackendOpenError && error.kind === 'spawn' && error.retryable && /spawn refused by the host policy/u.test(error.message),
    )
    assert.deepEqual(revoked, ['tk-worker-thrown'], 'the minted token never outlives the open it was minted for')
  })

  it('refuses a worker of another kind, an empty command, a missing dispatch id and a missing spawn with BackendOpenError(config / no-factory)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    await assert.rejects(backend.openWorker({ bot: botFor([], { agent: { kind: 'cli-acp', command: 'x', args: [] } }), cwd: undefined }, workerInput('/tmp', workerSink())), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /is not a claude-code \/ ccb-dev bot/u.test(error.message))
    await assert.rejects(backend.openWorker({ bot: botFor([], { agent: { kind: 'ccb-dev', command: '  ', args: [] } }), cwd: undefined }, workerInput('/tmp', workerSink())), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /empty ccb-dev command/u.test(error.message))
    await assert.rejects(backend.openWorker({ bot: botFor([]), cwd: undefined }, { worktreePath: '/tmp', task: 't', sink: workerSink() }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /dispatch id/u.test(error.message))
    const noFactory = createClaudeStreamJsonBackend({ readSoul: async () => SOUL })
    await assert.rejects(noFactory.openWorker({ bot: botFor([]), cwd: undefined }, workerInput('/tmp', workerSink())), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory')
    assert.equal(spawn.calls.length, 0, 'nothing was spawned for a refused worker')
  })

  it('cancel(cause) terminates the child, flushes the pending progress and reports no status', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    const { backend } = makeBackend(spawn, { limits: WORKER_LIMITS, issueToken: () => 'tk-worker-cancel', revokeToken: (token) => { revoked.push(token) } })
    t.after(() => backend.dispose())
    const sink = workerSink()
    const session = await backend.openWorker({ bot: botFor(['--mode', 'w-hang']), cwd: undefined }, workerInput('/tmp', sink))
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    // The child needs a moment to boot and print its frames; the cancel must land after the tool_use was read.
    await sleep(400)
    await session.cancel('stopped by the human')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the child is terminated')
    await until(() => spawn.calls[0]?.child.exitCode ?? spawn.calls[0]?.child.signalCode, (status) => status !== null, 'the child to exit')
    await sleep(500)
    assert.deepEqual(sink.statuses, [], 'a cancel never reports (host/dispatch settled it itself)')
    assert.deepEqual(sink.progress.map((step) => step.text), ['tool: Write · /wt/notes/worker.txt'], 'the progress buffered before the cancel still reaches the card')
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token is revoked with the child')
    await session.cancel('again')
  })

  it('the F12 budget: at workerRunMaxMs the adapter ends the child and reports nothing — host/dispatch owns the budget (failed + a terminated card)', async () => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    const { backend, logs } = makeBackend(spawn, { limits: { ...WORKER_LIMITS, workerRunMaxMs: 300 }, issueToken: () => 'tk-worker-budget', revokeToken: (token) => { revoked.push(token) } })
    const sink = workerSink()
    const session = await backend.openWorker({ bot: botFor(['--mode', 'w-hang']), cwd: undefined }, workerInput('/tmp', sink))
    await until(() => spawn.calls[0]?.terminates ?? 0, (count) => count >= 1, 'the child is terminated at the budget')
    await until(() => spawn.calls[0]?.child.exitCode ?? spawn.calls[0]?.child.signalCode, (status) => status !== null, 'the child to exit')
    await sleep(300)
    assert.deepEqual(sink.statuses, [], 'the adapter\'s own timer never reports: the dispatch would otherwise become F14 unknown instead of F12 failed')
    assert.equal(logs.some((entry) => entry.event === 'worker.failed'), false, 'the budget is not a failure of the run here')
    assert.ok(logs.some((entry) => entry.event === 'worker.open'), 'the run went through the worker path')
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token is revoked with the child')
    await session.cancel('after the budget')
    await backend.dispose()
  })

  it('cancel() resolves only after a child that handles SIGTERM has actually exited (the teardown is awaited, not fired and forgotten)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { limits: WORKER_LIMITS })
    t.after(() => backend.dispose())
    const sink = workerSink()
    const session = await backend.openWorker({ bot: botFor(['--mode', 'w-slow-term']), cwd: undefined }, workerInput('/tmp', sink))
    await until(() => sink.progress, (all) => all.length >= 1, 'the tool_use to be read')
    const started = Date.now()
    await session.cancel('stopped by the human')
    const waited = Date.now() - started
    const child = spawn.calls[0]?.child
    assert.ok(child?.exitCode !== null && child?.exitCode !== undefined, 'the child has exited when cancel() resolves')
    assert.ok(waited >= 350, `cancel() waited for the child's own SIGTERM cleanup (400 ms), not just for the signal: ${String(waited)} ms`)
    assert.deepEqual(sink.statuses, [], 'a cancel never reports')
  })

  it('a worker that echoes its token into narration, a tool command and a failed tool_result: none of it reaches the progress sink verbatim', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { limits: WORKER_LIMITS, issueToken: () => 'SECRETTOKEN123', revokeToken: () => undefined })
    t.after(() => backend.dispose())
    const sink = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-leak']), cwd: undefined }, workerInput('/tmp', sink))
    assert.deepEqual(await statusOf(sink), [{ kind: 'idle' }])
    await until(() => sink.progress, (all) => all.length >= 1, 'the progress step')
    await sleep(WORKER_LIMITS.workerProgressMinIntervalMs + 100)
    assert.ok(sink.progress.length >= 1)
    assert.ok(sink.progress.every((step) => !step.text.includes('SECRETTOKEN123')), `the token never reaches the card: ${JSON.stringify(sink.progress)}`)
    assert.ok(sink.progress.some((step) => step.text.includes('my token is [token]')), 'the narration is on the card with the token replaced')
    assert.ok(sink.progress.some((step) => step.text.includes('tool error: curl failed: Authorization: Bearer [token]')), 'a failed tool_result too')
    assert.equal(JSON.stringify(logs).includes('SECRETTOKEN123'), false, 'nor the log')
  })

  it('a user\'s own --mcp-config / --permission-prompt-tool are dropped for a worker (logged) — a worker gets no MCP tools and no way to ask — while a turn replaces the pair', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { limits: WORKER_LIMITS })
    t.after(() => backend.dispose())
    const sink = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-exit-nonzero', '--mcp-config', '/tmp/user-mcp.json', '--permission-prompt-tool', 'stdio']), cwd: undefined }, workerInput('/tmp', sink))
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.ok(argv.every((arg) => !/--mcp-config|--permission-prompt-tool|user-mcp\.json|stdio/u.test(arg)), `a worker never carries the user's prompt pair: ${JSON.stringify(argv)}`)
    assert.ok(logs.some((entry) => entry.event === 'backend.ownedFlagDropped' && entry.data.flag === '--mcp-config'))
    assert.ok(logs.some((entry) => entry.event === 'backend.ownedFlagDropped' && entry.data.flag === '--permission-prompt-tool'))
    await statusOf(sink)
    assert.deepEqual(buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--mcp-config', 'x.json', '--permission-prompt-tool', 'y'], persona: 'p', sessionId: undefined }).slice(0, 3), ['ccb-dev', '--mcp-config', 'x.json'], 'without the channel and without the worker flag a user pair is left alone (the documented turn behaviour)')
    assert.deepEqual(buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--mcp-config', 'x.json', '--permission-prompt-tool', 'y'], persona: 'p', sessionId: undefined, worker: true }).slice(0, 2), ['ccb-dev', '--print'])
  })

  it('dispose() ends a running worker without a report, and a later openWorker is refused — also one that was still awaiting its mkdir when the dispose began', async () => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { limits: WORKER_LIMITS })
    const sink = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-hang']), cwd: undefined }, workerInput('/tmp', sink))
    await until(() => spawn.calls.length, (count) => count === 1, 'the spawn')
    await backend.dispose()
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the worker child goes with the plugin')
    assert.ok(spawn.calls[0]?.child.exitCode !== null || spawn.calls[0]?.child.signalCode !== null, 'dispose() resolved after the child was gone')
    assert.deepEqual(sink.statuses, [], 'no status after a dispose: the sink\'s dispatch is gone')
    await assert.rejects(backend.openWorker({ bot: botFor([]), cwd: undefined }, workerInput('/tmp', workerSink())), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /is disposed/u.test(error.message))

    // The window between the first check and the spawn is the mkdir await: an open that crosses it while the plugin unloads must not spawn.
    const late = createNodeSpawn()
    const other = createClaudeStreamJsonBackend({
      spawn: late, readSoul: async () => SOUL, limits: WORKER_LIMITS, log: () => undefined, forwardStderr: () => undefined,
    })
    const opening = other.openWorker({ bot: botFor(['--mode', 'w-hang']), cwd: undefined }, workerInput(join(tmpdir(), `br-stream-json-late-${String(process.pid)}`), workerSink()))
    const disposing = other.dispose()
    await assert.rejects(opening, (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /is disposed/u.test(error.message))
    await disposing
    assert.equal(late.calls.length, 0, 'no child was spawned for an open that lost the race against dispose()')
  })

  it('S4 · disposeBot ends the bot\'s running worker without a report and revokes its token; another bot\'s worker keeps running; an unknown bot is a no-op', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    let issued = 0
    const { backend } = makeBackend(spawn, { limits: WORKER_LIMITS, issueToken: () => `tk-${String(++issued)}`, revokeToken: (token) => { revoked.push(token) } })
    t.after(() => backend.dispose())
    const mine = workerSink()
    const theirs = workerSink()
    await backend.openWorker({ bot: botFor(['--mode', 'w-hang']), cwd: undefined }, { worktreePath: '/tmp', task: 't', dispatchId: 'disp_mine', sink: mine })
    await backend.openWorker({ bot: botFor(['--mode', 'w-hang'], { id: 'bot-2' }), cwd: undefined }, { worktreePath: '/tmp', task: 't', dispatchId: 'disp_theirs', sink: theirs })
    await until(() => spawn.calls.length, (count) => count === 2, 'both spawns')
    await sleep(200)

    await backend.disposeBot('bot-unknown')
    assert.ok(spawn.calls.every((call) => call.terminates === 0), 'a bot the adapter holds nothing of: nothing is touched')
    assert.deepEqual(revoked, [])

    await backend.disposeBot('bot-1')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1, 'the bot\'s worker child was terminated')
    assert.ok(spawn.calls[0]?.child.exitCode !== null || spawn.calls[0]?.child.signalCode !== null, 'disposeBot resolved after the child was gone')
    await until(() => revoked, (tokens) => tokens.length === 1, 'the token of the gone child')
    assert.equal(revoked[0], 'tk-1')
    assert.deepEqual(mine.statuses, [], 'no status after the bot is gone: its dispatch is settled by the caller')
    assert.equal(spawn.calls[1]?.child.exitCode, null, 'another bot\'s worker keeps running')
    assert.equal(spawn.calls[1]?.terminates, 0)
    assert.deepEqual(theirs.statuses, [])
  })
})

describe('claude-stream-json · one session per (bot, room) (design 003 N2)', () => {
  it('two rooms of one bot deliver in parallel, each resuming its own room\'s stored session; the token of each child names its room', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dirA = mkdtempSync(join(tmpdir(), 'br-stream-json-a-'))
    const dirB = mkdtempSync(join(tmpdir(), 'br-stream-json-b-'))
    t.after(() => { rmSync(dirA, { recursive: true, force: true }); rmSync(dirB, { recursive: true, force: true }) })
    const asked: Array<[string, string | undefined]> = []
    const identities: Array<string | undefined> = []
    const { backend, logs } = makeBackend(spawn, {
      knownSession: (botId, roomId) => { asked.push([botId, roomId]); return roomId === undefined ? undefined : `sess-${roomId}` },
      onSession: () => undefined,
      issueToken: (identity) => { identities.push(identity.roomId); return `tk-${String(identities.length).padStart(3, '0')}` },
    })
    t.after(() => backend.dispose())
    const bot = botFor(['--mode', 'echo'])
    const inA = await backend.open({ bot, roomId: 'room-a', cwd: dirA }, makeSink())
    const inB = await backend.open({ bot, roomId: 'room-b', cwd: dirB }, makeSink())
    assert.deepEqual(asked, [['bot-1', 'room-a'], ['bot-1', 'room-b']], 'the stored session is asked for per (bot, room)')

    const [outA, outB] = await Promise.all([inA.deliver(turn('op-a', 'hello'), new AbortController().signal), inB.deliver(turn('op-b', 'hello'), new AbortController().signal)])

    assert.equal(outA.text, 'Part one for hello')
    assert.equal(outB.text, 'Part one for hello')
    assert.equal(spawn.calls.length, 2, 'one child per (bot, room) — the two rooms ran at once')
    const resumeByCwd = new Map(spawn.calls.map((call) => [call.spec.cwd, call.spec.argv[call.spec.argv.indexOf('--resume') + 1]]))
    assert.deepEqual(resumeByCwd.get(dirA), 'sess-room-a', 'room A\'s child resumes room A\'s session')
    assert.deepEqual(resumeByCwd.get(dirB), 'sess-room-b', 'room B\'s child resumes room B\'s session')
    assert.deepEqual(identities.slice(0, 2).sort(), ['room-a', 'room-b'], 'each child\'s token is bound to its room (a prompt it raises routes back there)')

    await backend.disposeRoom!(bot.id, 'room-a')

    assert.ok(logs.some((entry) => entry.event === 'backend.closed' && entry.data.roomId === 'room-a'), 'room A\'s binding is closed')
    assert.equal(logs.some((entry) => entry.event === 'backend.closed' && entry.data.roomId === 'room-b'), false, 'room B\'s binding stays')
    // Room B still answers on its own session; room A re-opens from its stored session id.
    const again = await inB.deliver(turn('op-b2', 'more'), new AbortController().signal)
    assert.equal(again.text, 'Part one for more')
    await backend.open({ bot, roomId: 'room-a', cwd: dirA }, makeSink())
    assert.equal(asked.at(-1)?.[1], 'room-a')
  })
})
