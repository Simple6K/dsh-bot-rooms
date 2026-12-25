/**
 * `backends/cli-acp` over a fake ACP agent (design 3.5 cli-acp column; S7 acceptance; A5 F5–F9):
 * handshake (`initialize` → `authenticate` → `session/load` | `resume` | `new`), a three-turn
 * conversation on one process with the persona at the head of every turn, intermediate
 * `session/update` → `onProgress`, permission requests answered by the human through the sink,
 * cancel (acknowledged and forced), process crash (F5), bad frames (F6a), the per-minute error
 * budget, idle dispose with the pending-turn check, workers and the config switch.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, TurnCancelled, TurnFailed, type ApprovalOutcome, type ApprovalRequest, type BackendSink, type BackendStatus, type ProgressStep, type TurnActivityEvent } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { createBackends } from '../../host/backends/index.ts'
import { AGENT_ERROR_DETAIL_MAX_CHARS, activityEventsOf, agentErrorDetail, composeTurnPrompt, createCliAcpBackend, permissionVerdict, type CliAcpBackendOptions, type Log } from '../../host/backends/cli-acp/index.ts'
import { createNodeSpawn, fakeAcpServer } from './helpers/node-spawn.ts'

const SOUL = 'You are Ada, a terse assistant.'

interface Sink extends BackendSink {
  readonly approvals: ApprovalRequest[]
  readonly progress: ProgressStep[]
  readonly activity: TurnActivityEvent[]
  readonly statuses: BackendStatus[]
  decide(outcome: ApprovalOutcome): void
  /** Resolves when the sink has received an approval request. */
  readonly asked: Promise<ApprovalRequest>
}

function makeSink(): Sink {
  const approvals: ApprovalRequest[] = []
  const progress: ProgressStep[] = []
  const activity: TurnActivityEvent[] = []
  const statuses: BackendStatus[] = []
  const waiters: Array<(outcome: ApprovalOutcome) => void> = []
  const asked = Promise.withResolvers<ApprovalRequest>()
  let askedOnce = false
  return {
    approvals, progress, activity, statuses, asked: asked.promise,
    onStatus: (state) => { statuses.push(state) },
    onApproval: (request) => {
      approvals.push(request)
      if (!askedOnce) {
        askedOnce = true
        asked.resolve(request)
      }
      return new Promise<ApprovalOutcome>((resolve) => { waiters.push(resolve) })
    },
    onProgress: async (step) => { progress.push(step) },
    onActivity: (event) => { activity.push(event) },
    decide: (outcome) => { waiters.shift()?.(outcome) },
  } as Sink
}

const LIMITS = { handshakeTimeoutMs: 5_000, cancelGraceMs: 300, eofGraceMs: 300, terminateGraceMs: 300, idleDisposeMs: 60_000, idleRecheckMs: 50 }

function makeBackend(spawn: ReturnType<typeof createNodeSpawn>, extra: Partial<CliAcpBackendOptions> = {}): { readonly backend: ReturnType<typeof createCliAcpBackend>; readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> } {
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => '', log, limits: LIMITS, ...extra })
  return { backend, logs }
}

function botFor(args: readonly string[], overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1', name: 'Ada', avatarColor: '#101010', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
    agent: { kind: 'cli-acp', command: process.execPath, args: [fakeAcpServer, ...args] },
    ...overrides,
  }
}

const turn = (operationId: string, body: string) => ({ operationId, trigger: { kind: 'post' as const, postId: 'p1', roomId: 'room-1' }, body, catchUp: '' })
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

describe('cli-acp handshake', () => {
  it('initialize → session/load for a known session, and the session id is reported back', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const { backend } = makeBackend(spawn, { knownSession: () => 'sess-known', onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    assert.deepEqual(sessions, ['sess-known'])
    assert.equal(spawn.calls.length, 1)
    assert.equal(spawn.calls[0]?.spec.cwd, '/tmp')
    assert.deepEqual(spawn.calls[0]?.spec.argv, [process.execPath, fakeAcpServer, '--mode', 'echo'])
    const output = await session.deliver(turn('op-1', 'hi'), new AbortController().signal)
    assert.equal(output.text, 'turn 1: hi')
  })

  it('falls back to session/resume, then session/new, when the stored session is unknown', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const logs: string[] = []
    const backend = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => '', knownSession: () => 'sess-gone', onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) }, log: (event) => { logs.push(event) }, limits: LIMITS })
    t.after(() => backend.dispose())
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    assert.equal(sessions.length, 1)
    assert.match(sessions[0] ?? '', /^sess-\d+$/u)
    assert.ok(logs.includes('backend.sessionReloadFailed') && logs.includes('backend.sessionResumeFailed'))
  })

  it('authenticates with the agent method before any session when the agent requires it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--auth']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'hi'), new AbortController().signal)
    assert.equal(output.text, 'turn 1: hi')
  })

  it('a rejected authenticate fails the open with the agent\'s own explanation from error.data (S3: a real ws acp answers -32603 "Internal error" + data.details)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    await assert.rejects(backend.open({ bot: botFor(['--mode', 'auth-reject', '--auth']), cwd: '/tmp' }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError)
      assert.equal(error.kind, 'config')
      assert.equal(error.retryable, false)
      assert.match(error.message, /authenticate: agent error -32603: JsonRpcError\(-32603\): Internal error \(Authentication not implemented\)/u)
      return true
    })
    // The agent's explanation is the only text a reader of the failure has; it is in the pure helper too.
    assert.equal(agentErrorDetail({ details: 'Authentication not implemented' }), 'Authentication not implemented')
    assert.equal(agentErrorDetail({ message: 'login required' }), 'login required')
    assert.equal(agentErrorDetail('plain text data'), 'plain text data')
    assert.equal(agentErrorDetail({ details: ' \u0007 ' }), undefined, 'only control characters → no detail')
    // S6: a bidi override must not reorder the explanation a human reads in the room.
    assert.equal(agentErrorDetail({ details: 'run \u202Ews providers login\u202C first' }), 'run ws providers login first')
    assert.equal(agentErrorDetail(undefined), undefined)
    assert.equal(agentErrorDetail({ other: 1 }), undefined)
    assert.equal(agentErrorDetail({ details: 'x'.repeat(500) })?.length, AGENT_ERROR_DETAIL_MAX_CHARS, 'the detail is cut')
  })

  it('fails with BackendOpenError (not retryable) when the agent speaks an unknown protocol version', async (t: TestContext) => {
    // `--mode echo` answers protocolVersion 1; a non-ACP program (a plain node -e) closes the stream or answers garbage instead.
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const bot = botFor([], { agent: { kind: 'cli-acp', command: process.execPath, args: ['-e', 'process.stdin.once("data", () => { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 99 } }) + "\\n"); setTimeout(() => process.exit(0), 50) })'] } })
    await assert.rejects(backend.open({ bot, cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'protocol' && !error.retryable)
    assert.equal(spawn.calls[0]?.terminates ?? 0, 0, 'a child that exits by itself needs no signal')
  })

  it('fails with no-factory when no spawn is configured', async () => {
    const backend = createCliAcpBackend({ readSoul: async () => SOUL, readMemory: async () => '' })
    await assert.rejects(backend.open({ bot: botFor([]), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory')
  })

  it('a child that exits before session/new carries its exit code and redacted stderr tail in the open error', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const forwarded: string[] = []
    const token = 'tk-acp-secret-001'
    const { backend } = makeBackend(spawn, { issueToken: () => token, forwardStderr: (chunk) => { forwarded.push(chunk) } })
    t.after(() => backend.dispose())
    const script = [
      'const lines=require("node:readline").createInterface({input:process.stdin});',
      'lines.on("line",(l)=>{const m=JSON.parse(l);',
      'if(m.method==="initialize")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{protocolVersion:1}}));',
      'else if(m.method==="session/new"){process.stderr.write("fatal: model missing token="+process.env.DSH_BOT_ROOMS_TOKEN+" tail\\n");process.exit(3)}})',
    ].join('')
    const bot = botFor([], { agent: { kind: 'cli-acp', command: process.execPath, args: ['-e', script] } })
    await assert.rejects(backend.open({ bot, cwd: '/tmp' }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError)
      assert.equal(error.kind, 'protocol')
      assert.equal(error.retryable, false)
      assert.match(error.message, /agent exited with code 3/u)
      assert.match(error.message, /fatal: model missing/u)
      assert.match(error.message, /token=\[token\]/u)
      assert.equal(error.message.includes(token), false, 'the minted CLI token never reaches the failure text')
      assert.equal(String(error), error.message, 'String(error) and causeOf(error) are the same single-prefixed text')
      assert.equal(String(error).includes('BackendOpenError: BackendOpenError'), false)
      return true
    })
    assert.equal(spawn.calls[0]?.spec.stdio.stderr, 'pipe')
    assert.ok(forwarded.join('').includes('fatal: model missing token=[token]'), 'the console also gets the redacted line')
    assert.equal(forwarded.join('').includes(token), false)
  })
})

describe('cli-acp conversation', () => {
  it('runs three turns on one process; every prompt starts with the persona, memory appears only when it changed', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    let memory = 'remembered fact'
    const backend = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => memory, limits: LIMITS })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--echo-full']), cwd: '/tmp' }, sink)
    const out1 = await session.deliver(turn('op-1', 'first question'), new AbortController().signal)
    const out2 = await session.deliver(turn('op-2', 'second question'), new AbortController().signal)
    memory = 'remembered fact\nnew fact'
    const out3 = await session.deliver(turn('op-3', 'third question'), new AbortController().signal)
    assert.equal(spawn.calls.length, 1, 'one process per bot')
    assert.ok(out1.text.startsWith('turn 1: '))
    assert.ok(out2.text.startsWith('turn 2: ') && out3.text.startsWith('turn 3: '))
    const prompt1 = out1.text.slice('turn 1: '.length)
    const prompt2 = out2.text.slice('turn 2: '.length)
    const prompt3 = out3.text.slice('turn 3: '.length)
    assert.ok(prompt1.startsWith(SOUL), 'persona at the head of every turn (R11)')
    assert.ok(prompt2.startsWith(SOUL) && prompt3.startsWith(SOUL))
    assert.ok(prompt1.includes('## Persistent memory') && prompt1.includes('remembered fact'))
    assert.equal(prompt2.includes('## Persistent memory'), false, 'unchanged memory is not repeated')
    assert.ok(prompt3.includes('new fact'), 'changed memory is injected as a whole on the next turn')
    assert.ok(prompt1.endsWith('first question') && prompt3.endsWith('third question'))
    assert.equal(prompt1.includes('## bot-rooms CLI'), false, 'no CLI section without a script path')
    assert.deepEqual(sink.progress.map((step) => step.text).slice(0, 3), ['thinking', 'tool: list files', 'tool completed'])
  })

  it('design 008 S4 · a turn raises onActivity: every update is a heartbeat (the message chunks too), the tool_call opens a line with its rawInput detail and the completion closes it; progress is unchanged', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, sink)
    assert.equal((await session.deliver(turn('op-1', 'hi'), new AbortController().signal)).text, 'turn 1: hi')
    assert.deepEqual(sink.activity.filter((event) => event.type !== 'heartbeat'), [
      { type: 'tool-start', callId: 'tc-1', name: 'list files', detail: 'ls -la src' },
      { type: 'tool-end', callId: 'tc-1', outcome: 'done' },
    ])
    // thought, tool_call, tool_call_update, two message chunks: one heartbeat each, in frame order, the first before the line opens.
    assert.equal(sink.activity.filter((event) => event.type === 'heartbeat').length, 5)
    assert.deepEqual(sink.activity.slice(0, 3).map((event) => event.type), ['heartbeat', 'heartbeat', 'tool-start'])
    assert.deepEqual(sink.progress.map((step) => step.text), ['thinking', 'tool: list files', 'tool completed'], 'the worker card channel is untouched')
  })

  it('design 008 F5 · the ACP child holds a minted CLI token, so the tool title and the rawInput detail are redacted whole before the ring sees them', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { issueToken: () => 'tk-acp-001' })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--token-in-tool']), cwd: '/tmp' }, sink)
    await session.deliver(turn('op-1', 'hi'), new AbortController().signal)
    assert.deepEqual(sink.activity.filter((event) => event.type !== 'heartbeat'), [
      { type: 'tool-start', callId: 'tc-1', name: 'list files [token]', detail: 'ls -la src [token]' },
      { type: 'tool-end', callId: 'tc-1', outcome: 'done' },
    ])
    assert.equal(JSON.stringify(sink.activity).includes('tk-acp-001'), false, 'the CLI token never reaches the sink')
    // The pure mapping redacts the title too: an ACP title is agent-authored free text, not a tool identifier.
    const redact = (text: string): string => text.split('tk-9').join('[token]')
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'tool_call', toolCallId: 'tc-3', title: 'check tk-9 now', rawInput: { command: 'echo tk-9' } }, redact), [{ type: 'heartbeat' }, { type: 'tool-start', callId: 'tc-3', name: 'check [token] now', detail: 'echo [token]' }])
  })

  it('design 008 S4 · the pure mapping: a failed tool_call_update fails the line, an in_progress one is a heartbeat, a call without id or rawInput still opens a line', () => {
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-9', status: 'failed' }), [{ type: 'heartbeat' }, { type: 'tool-end', callId: 'tc-9', outcome: 'failed' }])
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-9', status: 'in_progress' }), [{ type: 'heartbeat' }])
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'tool_call', kind: 'read', status: 'pending' }), [{ type: 'heartbeat' }, { type: 'tool-start', callId: '', name: 'read' }])
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'tool_call', toolCallId: 'tc-2', name: 'Read', rawInput: { file_path: '/a/b.ts' } }), [{ type: 'heartbeat' }, { type: 'tool-start', callId: 'tc-2', name: 'Read', detail: '/a/b.ts' }])
    assert.deepEqual(activityEventsOf({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }), [{ type: 'heartbeat' }])
  })

  it('tells the agent the CLI path, the token env reaches the child, and the cwd is the bot working dir', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const backend = createCliAcpBackend({
      spawn, readSoul: async () => SOUL, readMemory: async () => '', limits: LIMITS, cliPath: '/x/bin/bot-rooms.mjs',
      env: () => ({ [CLI_ENV.token]: 'secret-token-value', DSH_BOT_ROOMS_CLI_URL: 'http://127.0.0.1:1' }),
    })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--echo-full', '--cwd-out', '--env-out', CLI_ENV.token]), cwd: '/tmp/acp-cwd' }, makeSink())
    const output = await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.ok(output.text.startsWith('turn 1: cwd=/tmp/acp-cwd env=secret-token-value '))
    assert.ok(output.text.includes(`memory-write --bot-id bot-1`))
    const env = spawn.calls[0]?.spec.env ?? {}
    assert.equal(env[CLI_ENV.token], 'secret-token-value')
    assert.equal(env[CLI_ENV.botId], 'bot-1')
  })

  it('a bot without working dirs gets a scratch cwd, never its home directory (R6)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { fallbackCwd: () => '/tmp/acp-fallback' })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--cwd-out']), cwd: undefined }, makeSink())
    const output = await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.ok(output.text.startsWith('turn 1: cwd=/tmp/acp-fallback '))
  })

  it('through the registry the scratch cwd is $DSH_HOME/data/dsh-bot-rooms/cwd/<botId> (decision 13); the bare adapter without one fails config', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const on = createBackends({ ctx: { on: () => () => undefined, get: () => undefined } as never, readSoul: async () => SOUL, readMemory: async () => '', cliAcp: { enabled: true, spawn, limits: LIMITS } })
    const backend = on.backendFor(botFor(['--mode', 'echo'])) as ReturnType<typeof createCliAcpBackend>
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: undefined }, makeSink())
    await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME.trim().length > 0 ? process.env.DSH_HOME : join(homedir(), '.dsh')
    assert.equal(spawn.calls[0]?.spec.cwd, join(home, 'data', 'dsh-bot-rooms', 'cwd', 'bot-1'))
    const bare = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => '', limits: LIMITS })
    t.after(() => bare.dispose())
    await assert.rejects(bare.open({ bot: botFor(['--mode', 'echo']), cwd: undefined }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /no fallback cwd/u.test(error.message))
    assert.equal(spawn.calls.length, 1, 'nothing was spawned for the refused open')
  })
})

describe('cli-acp permissions (I19: the human decides)', () => {
  async function askPermission(t: TestContext, outcome: ApprovalOutcome, extra: Partial<CliAcpBackendOptions> = {}) {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, extra)
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'permission']), cwd: '/tmp' }, sink)
    const delivery = session.deliver(turn('op-9', 'run the tests'), new AbortController().signal)
    const request = await sink.asked
    sink.decide(outcome)
    const output = await delivery
    return { request, output, logs, sink }
  }

  it('allow → the agent receives the allow_once option and the reply names it', async (t: TestContext) => {
    const { request, output } = await askPermission(t, 'allowed-once')
    assert.equal(request.callId, 'call-1')
    assert.equal(request.toolName, 'bash')
    assert.equal(request.reason, 'run tests')
    assert.equal(request.turnOpId, 'op-9')
    assert.ok(output.text.startsWith('permission:selected:opt-allow '))
  })

  it('reject → the reject_once option', async (t: TestContext) => {
    const { output } = await askPermission(t, 'rejected')
    assert.ok(output.text.startsWith('permission:selected:opt-reject '))
  })

  it('unavailable → the tool is refused through a reject option when the agent offers one (F8), cancelled otherwise', async (t: TestContext) => {
    const { output } = await askPermission(t, 'unavailable')
    assert.ok(output.text.startsWith('permission:selected:opt-reject '))
    assert.deepEqual(permissionVerdict('unavailable', [{ optionId: 'a', kind: 'allow_once' }]), { outcome: { outcome: 'cancelled' } })
  })

  it('an allowlisted tool never reaches the human', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn, { isAllowed: () => true })
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'permission']), cwd: '/tmp' }, sink)
    const output = await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.ok(output.text.startsWith('permission:selected:opt-allow '))
    assert.equal(sink.approvals.length, 0)
  })

  it('maps outcomes onto the options the agent offered', () => {
    const options = [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'b', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_once' }]
    assert.deepEqual(permissionVerdict('allowed-once', options), { outcome: { outcome: 'selected', optionId: 'a' } })
    assert.deepEqual(permissionVerdict('allowed-once', options.slice(1)), { outcome: { outcome: 'selected', optionId: 'b' } })
    assert.deepEqual(permissionVerdict('rejected', options), { outcome: { outcome: 'selected', optionId: 'r' } })
    assert.deepEqual(permissionVerdict('unavailable', options), { outcome: { outcome: 'selected', optionId: 'r' } })
    assert.deepEqual(permissionVerdict('rejected', options.slice(0, 2)), { outcome: { outcome: 'cancelled' } })
    assert.deepEqual(permissionVerdict('cancelled', options), { outcome: { outcome: 'cancelled' } })
  })

  it('prompt composition: persona, memory, CLI, body', () => {
    const text = composeTurnPrompt({ soul: ' SOUL ', memory: ' MEM ', cli: 'CLI', body: 'BODY' })
    assert.equal(text, 'SOUL\n\n---\n\n## Persistent memory (MEMORY.md — change it only through the bot-rooms CLI)\nMEM\n\n---\n\nCLI\n\n---\n\nBODY')
    assert.equal(composeTurnPrompt({ soul: '', memory: undefined, cli: undefined, body: 'BODY' }), 'BODY')
  })
})

describe('cli-acp cancel', () => {
  it('an acknowledged cancel rejects the turn with TurnCancelled and keeps the process', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'cancel']), cwd: '/tmp' }, makeSink())
    const controller = new AbortController()
    const delivery = session.deliver(turn('op-1', 'q'), controller.signal)
    await sleep(150)
    controller.abort('cancelled by user')
    await assert.rejects(delivery, (error: unknown) => error instanceof TurnCancelled && error.cause === 'cancelled by user')
    assert.equal(spawn.calls[0]?.terminates, 0, 'a cooperative agent is not signalled')
    assert.equal(spawn.calls[0]?.child.exitCode, null)
    const again = await session.deliver(turn('op-2', 'q2'), new AbortController().signal)
    assert.ok(again.text.startsWith('turn 2: '))
    assert.equal(spawn.calls.length, 1)
  })

  it('a cancel the agent ignores disposes the process after the grace (stdin EOF, then signal — F5 ladder)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'cancel-silent']), cwd: '/tmp' }, makeSink())
    const controller = new AbortController()
    const delivery = session.deliver(turn('op-1', 'q'), controller.signal)
    await sleep(150)
    controller.abort('cancelled by user')
    await assert.rejects(delivery, (error: unknown) => error instanceof TurnCancelled && error.cause === 'cancelled by user')
    // The ladder is EOF first: a child that honours stdin EOF exits without a signal; one that does not is terminated.
    assert.equal(spawn.calls[0]?.child.stdin?.writableEnded, true)
    await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'child exit')
    assert.ok(logs.some((entry) => entry.event === 'backend.cancelForced'))
    assert.equal(spawn.calls[0]?.terminates, 0, 'EOF alone was enough for the fake')
  })

  it('cancelling during a pending permission answers the agent with cancelled', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'permission']), cwd: '/tmp' }, sink)
    const controller = new AbortController()
    const delivery = session.deliver(turn('op-1', 'q'), controller.signal)
    await sink.asked
    controller.abort('cancelled by user')
    await assert.rejects(delivery, (error: unknown) => error instanceof TurnCancelled)
    // The agent answered stopReason cancelled (cooperative), so no signal was needed; a late human decision is ignored.
    assert.equal(spawn.calls[0]?.terminates, 0)
    sink.decide('allowed-once')
    await sleep(100)
    assert.equal(sink.approvals.length, 1)
  })

  it('BackendSession.cancel aborts the in-flight turn with the given cause', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'cancel']), cwd: '/tmp' }, makeSink())
    const delivery = session.deliver(turn('op-1', 'q'), new AbortController().signal)
    await sleep(150)
    await session.cancel('plugin disposed')
    await assert.rejects(delivery, (error: unknown) => error instanceof TurnCancelled && error.cause === 'plugin disposed')
  })
})

describe('cli-acp failure handling', () => {
  it('F5: a crashed process fails the turn and the next open spawns a fresh one', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'crash']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'q'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /connection closed/iu.test(error.reason))
    const next = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    const output = await next.deliver(turn('op-2', 'q'), new AbortController().signal)
    assert.equal(spawn.calls.length, 2)
    assert.equal(output.text, 'turn 1: q')
  })

  it('F6a: a few bad frames are counted and tolerated; ten in a row close the connection', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'garbage']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.equal(output.text, 'turn 1: q')
    assert.equal(logs.filter((entry) => entry.event === 'backend.badFrame').length, 5)
    await backend.dispose()
    const spawn2 = createNodeSpawn()
    const { backend: backend2 } = makeBackend(spawn2)
    t.after(() => backend2.dispose())
    const session2 = await backend2.open({ bot: botFor(['--mode', 'garbage-forever']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session2.deliver(turn('op-1', 'q'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /consecutive bad frames/iu.test(error.reason))
  })

  it('error budget: five handler errors in a minute fail the turn and dispose the process', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'handler-errors']), cwd: '/tmp' }, sink)
    await assert.rejects(session.deliver(turn('op-1', 'q'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /error budget exceeded/u.test(error.reason))
    assert.equal(sink.statuses.filter((state) => state.kind === 'error').length, 5)
    assert.ok(logs.some((entry) => entry.event === 'backend.errorBudget'))
    await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'disposed child')
  })

  it('an agent that stops without text fails the turn instead of returning a default', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const bot = botFor([], { agent: { kind: 'cli-acp', command: process.execPath, args: ['-e', [
      'const lines=require("node:readline").createInterface({input:process.stdin});',
      'lines.on("line",(l)=>{const m=JSON.parse(l);if(m.method==="initialize")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{protocolVersion:1}}));else if(m.method==="session/new")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{sessionId:"s"}}));else if(m.method==="session/prompt")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{stopReason:"end_turn"}}))})',
    ].join('')] } })
    const session = await backend.open({ bot, cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'q'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /without a text reply/u.test(error.reason))
  })
})

describe('cli-acp lifecycle', () => {
  it('idle dispose after the limit when nothing is pending; postponed while a turn is queued', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    let pending = false
    const { backend, logs } = makeBackend(spawn, { hasPending: () => pending, limits: { ...LIMITS, idleDisposeMs: 60, idleRecheckMs: 30 } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    pending = true
    await sleep(200)
    assert.equal(spawn.calls[0]?.child.exitCode, null, 'pending work keeps the process')
    pending = false
    await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'idle dispose')
    assert.ok(logs.some((entry) => entry.event === 'backend.idleDispose'))
    const again = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await again.deliver(turn('op-2', 'q2'), new AbortController().signal)
    assert.equal(spawn.calls.length, 2, 'a disposed bot is respawned on the next turn')
  })

  it('dispose() tears every child down through the ladder', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    assert.equal(spawn.calls[0]?.child.exitCode, null)
    await backend.dispose()
    assert.notEqual(spawn.calls[0]?.child.exitCode, null)
  })

  it('S4 · disposeBot sends the bot\'s session process and its workers through the ladder and revokes their tokens; another bot\'s process stays; an unknown bot is a no-op', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const revoked: string[] = []
    let issued = 0
    const { backend, logs } = makeBackend(spawn, { issueToken: () => `tok-${String(++issued)}`, revokeToken: (token) => { revoked.push(token) } })
    t.after(() => backend.dispose())
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await backend.open({ bot: botFor(['--mode', 'echo'], { id: 'bot-2' }), cwd: '/tmp' }, makeSink())
    await backend.openWorker({ bot: botFor(['--mode', 'hold']), cwd: '/tmp/wt' }, { worktreePath: '/tmp/wt', task: 'fix the bug', dispatchId: 'disp-1', sink: makeSink() })
    assert.deepEqual(spawn.calls.map((call) => call.child.exitCode), [null, null, null], 'the bot\'s session, the other bot\'s session and the worker are all alive')

    await backend.disposeBot('bot-unknown')
    assert.deepEqual(spawn.calls.map((call) => call.child.exitCode), [null, null, null], 'a bot the adapter holds nothing of: nothing is touched')
    assert.deepEqual(revoked, [])

    await backend.disposeBot('bot-1')
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'the bot\'s session process is gone')
    assert.notEqual(spawn.calls[2]?.child.exitCode, null, 'the bot\'s worker is gone')
    assert.equal(spawn.calls[1]?.child.exitCode, null, 'another bot\'s process stays')
    assert.deepEqual([...revoked].sort(), ['tok-1', 'tok-3'], 'every process that went took its token with it — the other bot keeps its own')
    assert.equal(logs.filter((entry) => entry.event === 'backend.closed' && entry.data.botId === 'bot-1').length, 2, 'session and worker each logged one close')
    // The bot is off the table: a later open spawns a fresh process (whether it may is the turns module\'s gate, D3 — not the adapter\'s).
    const again = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    assert.equal((await again.deliver(turn('op-2', 'q2'), new AbortController().signal)).text, 'turn 1: q2')
    assert.equal(spawn.calls.length, 4)
    await backend.disposeBot('bot-1')
    assert.notEqual(spawn.calls[3]?.child.exitCode, null, 'the second disposeBot closes the respawned process too')
  })

  it('S4 · disposeBot clears the idle timer: no idle dispose fires afterwards, the teardown runs once, and the in-flight turn ends as cancelled', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { limits: { ...LIMITS, idleDisposeMs: 150, idleRecheckMs: 30 } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'hold']), cwd: '/tmp' }, makeSink())
    const holding = session.deliver(turn('op-1', 'q'), new AbortController().signal)
    // The rejection is asserted below; a handler here keeps it from surfacing as unhandled in between.
    void holding.catch(() => undefined)
    // The held prompt only streams text chunks (no sink signal): the same settle window the cancel tests use.
    await sleep(200)
    await backend.disposeBot('bot-1')
    await assert.rejects(holding, (error: unknown) => error instanceof TurnCancelled && error.cause === 'bot removed')
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'the held process is gone')
    // Longer than idleDisposeMs: the timer of the disposed session must not fire a second teardown.
    await sleep(300)
    assert.equal(logs.some((entry) => entry.event === 'backend.idleDispose'), false)
    assert.equal(logs.filter((entry) => entry.event === 'backend.closed' && entry.data.botId === 'bot-1').length, 1)
  })

  it('S4 · disposeBot never throws: a failing token registry is reported and the child still goes', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { issueToken: () => 'tok-x', revokeToken: () => { throw new Error('registry down') } })
    t.after(() => backend.dispose())
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await backend.disposeBot('bot-1')
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'the revoke failure did not leave the child alive')
    assert.ok(logs.some((entry) => entry.event === 'backend.teardownFailed' && entry.data.reason === 'Error: registry down'))
  })

  it('a worker of the same bot closing does not orphan the bot session: the next open reuses it and dispose() closes it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn)
    t.after(() => backend.dispose())
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    // The worker runs under its bot's id; its echo prompt ends at once and the adapter tears the worker down.
    await backend.openWorker({ bot: botFor(['--mode', 'echo']), cwd: '/tmp/wt' }, { worktreePath: '/tmp/wt', task: 'fix the bug', dispatchId: 'disp-1', sink: makeSink() })
    await until(() => spawn.calls[1]?.child.exitCode, (code) => code !== null, 'worker exit')
    await until(() => logs.filter((entry) => entry.event === 'backend.closed').length, (count) => count >= 1, 'worker closed')
    assert.equal(spawn.calls[0]?.child.exitCode, null, 'the bot session outlives its worker')
    await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    assert.equal(spawn.calls.length, 2, 'one process for the bot and one for the worker: no second session for the same bot')
    await backend.dispose()
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'dispose() closes the bot session after one of its workers ran')
  })

  it('probeReply knows in-process outputs only (F18)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.deepEqual(await backend.probeReply(botFor([]), 'op-1'), { kind: 'text', text: 'turn 1: q' })
    assert.deepEqual(await backend.probeReply(botFor([]), 'op-other'), { kind: 'unreadable' })
  })

  it('workers run as their own process with the dispatch id in the env and the CLI contract in the prompt', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sink = makeSink()
    const backend = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => '', limits: LIMITS, cliPath: '/x/bin/bot-rooms.mjs' })
    t.after(() => backend.dispose())
    const worker = await backend.openWorker({ bot: botFor(['--mode', 'echo', '--echo-full']), cwd: '/tmp/wt' }, { worktreePath: '/tmp/wt', task: 'fix the bug', dispatchId: 'disp-1', sink })
    const exit = await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'worker exit')
    assert.equal(exit, 0)
    const spec = spawn.calls[0]?.spec
    assert.equal(spec?.cwd, '/tmp/wt')
    assert.equal(spec?.env?.[CLI_ENV.dispatchId], 'disp-1')
    assert.deepEqual(spec?.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    assert.ok(sink.progress.length >= 3, 'worker progress reached the sink')
    assert.deepEqual(sink.activity, [], 'design 008 F13: a worker session raises no activity, even into a sink that could take it')
    await worker.cancel('done')
    const worker2 = await backend.openWorker({ bot: botFor(['--mode', 'hold']), cwd: '/tmp/wt' }, { worktreePath: '/tmp/wt', task: 'fix the bug', dispatchId: 'disp-2', sink })
    await sleep(150)
    await worker2.cancel('cancelled by user')
    await until(() => spawn.calls[1]?.child.exitCode, (code) => code !== null, 'cancelled worker exit')
  })

  it('the config switch marks cli-acp bots backend-less; without a subprocess service open fails no-factory', async () => {
    const log = (events: string[]) => (event: string) => { events.push(event) }
    const disabled: string[] = []
    const off = createBackends({ ctx: { on: () => () => undefined, get: () => undefined } as never, readSoul: async () => '', readMemory: async () => '', cliAcp: { enabled: false }, log: log(disabled) })
    assert.equal(off.backendFor(botFor([])), undefined)
    assert.ok(disabled.includes('backend.disabled'))
    // A disabled cli-acp still routes workers per kind: cli-acp has no backend (dispatch fails visibly), dsh-agent keeps its own.
    assert.ok(off.openWorker !== undefined)
    await assert.rejects(off.openWorker({ bot: botFor([]), cwd: '/tmp' }, { worktreePath: '/w', task: 't', sink: makeSink() }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /no backend/u.test(error.message))
    assert.equal(off.openWorker === undefined, false)
    const on = createBackends({ ctx: { on: () => () => undefined, get: () => undefined } as never, readSoul: async () => '', readMemory: async () => '', cliAcp: { enabled: true } })
    const backend = on.backendFor(botFor([]))
    assert.ok(backend !== undefined)
    await assert.rejects(backend.open({ bot: botFor([]), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory')
    assert.notEqual(on.backendFor(botFor([], { agent: { kind: 'dsh-agent' } })), undefined, 'dsh-agent bots are unaffected')
  })

  it('F4: a handshake the agent never answers times out and the child goes through the teardown ladder (not leaked)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend, logs } = makeBackend(spawn, { limits: { ...LIMITS, handshakeTimeoutMs: 200, eofGraceMs: 200, terminateGraceMs: 1_000 } })
    t.after(() => backend.dispose())
    // A process that reads stdin and never answers `initialize`.
    const silent = botFor([], { agent: { kind: 'cli-acp', command: process.execPath, args: ['-e', 'process.stdin.on("data", () => {}); setInterval(() => {}, 1000)'] } })
    await assert.rejects(backend.open({ bot: silent, cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'protocol' && /initialize timed out/u.test(error.message))
    const child = spawn.calls[0]
    assert.ok(child !== undefined)
    assert.equal(child.child.stdin?.writableEnded, true, 'stdin EOF was sent')
    // A child that ignores EOF is terminated (then it ends by signal, `exitCode` stays null); one that
    // honours it exits by itself. Either way it is gone.
    const gone = (): boolean => child.child.exitCode !== null || child.child.signalCode !== null
    await until(gone, (ok) => ok, 'handshake-failed child gone', 5_000)
    assert.ok(child.terminates >= 1 || child.child.exitCode !== null, 'the child of a failed handshake is gone')
    assert.ok(logs.some((entry) => entry.event === 'backend.closed'))
  })

  it('each spawn gets its own CLI token bound to the bot / dispatch; the env never carries a shared one; teardown revokes it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const issued: Array<{ readonly botId: string; readonly dispatchId: string | undefined }> = []
    const revoked: string[] = []
    const backend = createCliAcpBackend({
      spawn, readSoul: async () => SOUL, readMemory: async () => '', limits: LIMITS, cliPath: '/x/bin/bot-rooms.mjs',
      // The shared env still names a token (as a test double would); the per-spawn one must replace it.
      env: () => ({ [CLI_ENV.token]: 'shared-token-must-not-reach-the-child', DSH_BOT_ROOMS_CLI_URL: 'http://127.0.0.1:1' }),
      issueToken: (identity) => { issued.push(identity); return `tok-${String(issued.length)}` },
      revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--env-out', CLI_ENV.token]), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'q'), new AbortController().signal)
    assert.ok(output.text.includes('env=tok-1 '), 'the child saw its own token, not the shared one')
    const env = spawn.calls[0]?.spec.env ?? {}
    assert.equal(env[CLI_ENV.token], 'tok-1')
    assert.equal(env[CLI_ENV.botId], 'bot-1')
    assert.equal(env[CLI_ENV.dispatchId], undefined)
    assert.deepEqual(issued, [{ botId: 'bot-1', dispatchId: undefined }])
    const workerSink = makeSink()
    await backend.openWorker({ bot: botFor(['--mode', 'hold']), cwd: '/tmp/wt' }, { worktreePath: '/tmp/wt', task: 't', dispatchId: 'disp-9', sink: workerSink })
    assert.equal(spawn.calls[1]?.spec.env?.[CLI_ENV.token], 'tok-2')
    assert.equal(spawn.calls[1]?.spec.env?.[CLI_ENV.dispatchId], 'disp-9')
    assert.deepEqual(issued[1], { botId: 'bot-1', dispatchId: 'disp-9' })
    assert.deepEqual(revoked, [], 'nothing is revoked while the processes live')
    await backend.dispose()
    assert.deepEqual([...revoked].sort(), ['tok-1', 'tok-2'], 'every process took its token with it')
  })
})

describe('cli-acp · one session per (bot, room) (design 003 N2)', () => {
  it('two rooms of one bot are two processes with their own cwd and session; disposeRoom ends one process and leaves the other answering', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: Array<[string | undefined, string]> = []
    const { backend, logs } = makeBackend(spawn, { onSession: (_botId, roomId, sessionId) => { sessions.push([roomId, sessionId]) } })
    t.after(() => backend.dispose())
    const bot = botFor(['--mode', 'echo'])
    const inA = await backend.open({ bot, roomId: 'room-a', cwd: '/tmp' }, makeSink())
    const inB = await backend.open({ bot, roomId: 'room-b', cwd: '/tmp' }, makeSink())
    await backend.open({ bot, roomId: 'room-a', cwd: '/tmp' }, makeSink())
    assert.equal(spawn.calls.length, 2, 'a process per (bot, room); the second open of room A reused its session')
    assert.deepEqual(sessions.map(([roomId]) => roomId), ['room-a', 'room-b'], 'each room\'s session id is reported for that room')

    await backend.disposeRoom!(bot.id, 'room-a')

    await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'room A\'s process exit')
    assert.equal(spawn.calls[1]?.child.exitCode, null, 'room B\'s process is untouched')
    assert.ok(logs.some((entry) => entry.event === 'backend.closed' && entry.data.roomId === 'room-a'))
    // Room B's session still answers; room A's is gone and delivers nothing.
    const output = await inB.deliver(turn('op-b', 'hi'), new AbortController().signal)
    assert.equal(output.text, 'turn 1: hi')
    await assert.rejects(inA.deliver(turn('op-a', 'hi'), new AbortController().signal))
  })
})

describe('cli-acp · forks (design 011 S3)', () => {
  const readRecord = (spawn: ReturnType<typeof createNodeSpawn>): Array<Record<string, unknown>> => {
    const path = spawn.calls[0]?.spec.argv.find((_, i, all) => all[i - 1] === '--record')
    assert.ok(path !== undefined, 'the fake agent was asked to record its session methods')
    return readFileSync(path, 'utf8').trim().split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  it('F7 · forkReady is false until the session answered and true once the agent advertised session/fork (canFork stays true meanwhile: unknown is not unsupported); the fork is session/fork with the trunk id on the SAME process, its reply names its own session, and its id is never reported (N4)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const sessions: string[] = []
    const logs: string[] = []
    const backend = createCliAcpBackend({
      spawn, readSoul: async () => SOUL, readMemory: async () => '', knownSession: () => undefined,
      onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) }, log: (event) => { logs.push(event) }, limits: LIMITS,
    })
    t.after(() => backend.dispose())
    const dir = mkdtempSync(join(tmpdir(), 'br-acp-fork-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'echo', '--fork', '--slow-init', '300', '--record', join(dir, 'record.json')])
    const opening = backend.open({ bot, roomId: 'room-1', cwd: '/tmp' }, makeSink())
    await sleep(50)
    assert.equal(backend.forkReady?.('bot-1', 'room-1'), false, 'no session yet: nothing to fork from — not ready (trunk-busy), not "unsupported"')
    assert.equal(backend.canFork?.('bot-1', 'room-1'), true, 'the agent has not answered initialize: the backend is not known to refuse')
    const trunk = await opening
    const trunkId = sessions[0] as string
    assert.match(trunkId, /^sess-\d+$/u, 'the slow agent answered and the session was created')
    assert.equal(backend.canFork?.('bot-1', 'room-1'), true, 'the agent advertised session/fork')
    assert.equal(backend.forkReady?.('bot-1', 'room-1'), true)
    assert.equal(backend.forkReady?.('bot-1', 'room-other'), false)
    assert.equal(backend.forkReady?.('bot-2', 'room-1'), false)

    const forkSink = makeSink()
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: '/tmp', fork: { turnOpId: 'op-fork' } }, forkSink)
    assert.equal(spawn.calls.length, 1, 'the fork is a second session on the trunk\'s process, not a process')
    const record = readRecord(spawn)
    const asked = record.find((entry) => entry.method === 'session/fork')
    assert.deepEqual({ of: asked?.of, cwd: asked?.cwd }, { of: trunkId, cwd: '/tmp' }, 'session/fork names the trunk session')
    assert.deepEqual(sessions, [trunkId], 'N4: the fork id is never reported through onSession')
    assert.ok(logs.includes('backend.fork'))
    const output = await fork.deliver(turn('op-fork', 'fork me'), new AbortController().signal)
    assert.equal(output.text, 'turn 1: fork me', 'the fork\'s prompt ran on its own session')
    const prompt = readRecord(spawn).find((entry) => entry.method === 'session/prompt')
    assert.match(String(prompt?.sessionId), /^sess-fork-\d+$/u)
    assert.ok(String(prompt?.promptText).endsWith('fork me'), 'the fork was prompted with the turn body, persona and all')
    assert.deepEqual(await backend.probeReply(bot, 'op-fork'), { kind: 'text', text: 'turn 1: fork me' })
    // The trunk still answers on its own session afterwards: the fork did not disturb it.
    assert.equal((await trunk.deliver(turn('op-trunk', 'still here'), new AbortController().signal)).text, 'turn 2: still here')
    const prompts = readRecord(spawn).filter((entry) => entry.method === 'session/prompt')
    assert.equal(prompts[1]?.sessionId, trunkId)
    await fork.cancel('nothing left')
  })

  it('an agent that did not advertise fork: canFork is false and a fork open is refused for good (method not found, nothing prompted); an agent that cannot fork right now refuses retryably', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const plain = botFor(['--mode', 'echo'])
    const trunk = await backend.open({ bot: plain, roomId: 'room-1', cwd: '/tmp' }, makeSink())
    assert.equal(backend.canFork?.('bot-1', 'room-1'), false, 'known not to support fork: no-fork')
    assert.equal(backend.forkReady?.('bot-1', 'room-1'), false)
    await assert.rejects(backend.open({ bot: plain, roomId: 'room-1', cwd: '/tmp', fork: { turnOpId: 'op-fork' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError && error.retryable === false, 'final: this trunk will never fork')
      assert.match(error.message, /did not advertise session\/fork/u)
      return true
    })
    await trunk.cancel('unused')

    const refusing = createCliAcpBackend({ spawn, readSoul: async () => SOUL, readMemory: async () => '', limits: LIMITS })
    t.after(() => refusing.dispose())
    await refusing.open({ bot: botFor(['--mode', 'fork-refuse', '--fork']), roomId: 'room-1', cwd: '/tmp' }, makeSink())
    assert.equal(refusing.canFork?.('bot-1', 'room-1'), true, 'the capability is advertised; the refusal is per attempt')
    await assert.rejects(refusing.open({ bot: botFor(['--mode', 'fork-refuse', '--fork']), roomId: 'room-1', cwd: '/tmp', fork: { turnOpId: 'op-fork' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError && error.retryable === true, 'retryable: the turn goes back to the FIFO, another fork may take')
      assert.match(error.message, /cannot fork now/u)
      return true
    })
    assert.equal(spawn.calls.length, 2, 'no process was spawned for a refused fork')
    await assert.rejects(refusing.open({ bot: botFor(['--mode', 'fork-refuse', '--fork']), roomId: 'room-none', cwd: '/tmp', fork: { turnOpId: 'op-fork' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError && error.retryable === false)
      assert.match(error.message, /no live cli-acp session in room room-none/u)
      return true
    })
  })

  it('N6 / L8: a fork\'s permission request is raised on the fork\'s own sink and turn while the trunk\'s waits on its own; disposeRoom aborts both with the process', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const { backend } = makeBackend(spawn)
    t.after(() => backend.dispose())
    const bot = botFor(['--mode', 'permission', '--fork'])
    const trunkSink = makeSink()
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: '/tmp' }, trunkSink)
    const trunkTurn = trunk.deliver(turn('op-trunk', 'hold'), new AbortController().signal)
    void trunkTurn.catch(() => undefined)
    const trunkAsk = await trunkSink.asked
    assert.equal(trunkAsk.turnOpId, 'op-trunk')

    const forkSink = makeSink()
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: '/tmp', fork: { turnOpId: 'op-fork' } }, forkSink)
    const forkTurn = fork.deliver(turn('op-fork', 'fork me'), new AbortController().signal)
    void forkTurn.catch(() => undefined)
    // Bounded: a request routed to the wrong sink would otherwise leave this wait (and with it the test) hanging.
    const forkAsk = await Promise.race([forkSink.asked, sleep(5_000).then(() => { throw new Error('the fork\'s sink was never asked — the request went elsewhere') })])
    assert.equal(forkAsk.turnOpId, 'op-fork', 'the card belongs to the fork\'s turn (routed by sessionId)')
    assert.equal(trunkSink.approvals.length, 1, 'the trunk saw no second request')

    await backend.disposeRoom!('bot-1', 'room-1')
    await assert.rejects(trunkTurn, (error: unknown) => error instanceof TurnCancelled && error.cause === 'session closed')
    await assert.rejects(forkTurn, (error: unknown) => error instanceof TurnCancelled && error.cause === 'session closed')
    await until(() => spawn.calls[0]?.child.exitCode, (code) => code !== null, 'the process exit')
  })
})
