/**
 * Design 011 S3, the stream-json column: a fork turn is a second print-mode child of the trunk's session — `--resume <trunk id>
 * --fork-session`, spawned and judged by `open` (first of: init frame = fork took; exit before any message = refused → the open rejects
 * retryably, L2; quiet window `forkHandshakeMs` elapsed with the child alive = accepted, its init comes only after `deliver` writes the
 * message), the fork's id never written to the row (N4), two children of one bot in parallel, the trunk's in-flight guard untouched, the
 * fork's prompt requests on the fork's own sink (N6), and `disposeRoom` / `cancel` ending a fork child — before or after its `deliver`.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, TurnCancelled, type ApprovalOutcome, type ApprovalRequest, type BackendSink, type TurnActivityEvent } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { createClaudeStreamJsonBackend, type ClaudeStreamJsonBackendOptions, type PromptRequestInfo } from '../../host/backends/claude-stream-json/index.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { startPromptHost } from './helpers/prompt-host.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50, forkHandshakeMs: 1_000 }
const BASH = { tool_name: 'Bash', tool_use_id: 'toolu_bash_1', input: { command: 'rm -rf /tmp/x', description: 'clean up' } }

interface Sink extends BackendSink {
  readonly approvals: ApprovalRequest[]
  readonly activity: TurnActivityEvent[]
  nextApproval: (request: ApprovalRequest) => Promise<ApprovalOutcome>
}

function makeSink(): Sink {
  const sink = {
    approvals: [] as ApprovalRequest[],
    activity: [] as TurnActivityEvent[],
    nextApproval: (_request: ApprovalRequest): Promise<ApprovalOutcome> => new Promise<ApprovalOutcome>(() => undefined),
    onStatus: () => undefined,
    onProgress: async () => undefined,
    onActivity: (event: TurnActivityEvent) => { sink.activity.push(event) },
    onApproval: (request: ApprovalRequest): Promise<ApprovalOutcome> => { sink.approvals.push(request); return sink.nextApproval(request) },
  }
  return sink
}

function botFor(args: readonly string[]): Bot {
  return {
    id: 'bot-1', name: 'Ada', avatarColor: '#101010', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
    agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, ...args] },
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

interface Built {
  readonly backend: ReturnType<typeof createClaudeStreamJsonBackend>
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly sessions: string[]
}

function makeBackend(spawn: ReturnType<typeof createNodeSpawn>, extra: Partial<ClaudeStreamJsonBackendOptions> = {}): Built {
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const sessions: string[] = []
  const backend = createClaudeStreamJsonBackend({
    spawn, readSoul: async () => SOUL, limits: LIMITS,
    knownSession: () => undefined, onSession: (_botId, _roomId, sessionId) => { sessions.push(sessionId) },
    log: (event, data) => { logs.push({ event, data }) }, forwardStderr: () => undefined,
    ...extra,
  })
  return { backend, spawn, logs, sessions }
}

function recorded(spawn: ReturnType<typeof createNodeSpawn>, index: number): { readonly argv: string[]; readonly stdinLines: string[] } {
  const path = spawn.calls[index]?.spec.argv.find((_, i, all) => all[i - 1] === '--record')
  assert.ok(path !== undefined, 'the fake CLI was asked to record its argv')
  return JSON.parse(readFileSync(path, 'utf8')) as { readonly argv: string[]; readonly stdinLines: string[] }
}

/** Whether a spawned child has exited — by exit code or by the terminating signal the ladder's SIGTERM gives a hanging fake. */
const gone = (call: ReturnType<typeof createNodeSpawn>['calls'][number] | undefined): boolean => call !== undefined && (call.child.exitCode !== null || call.child.signalCode !== null)

describe('claude-stream-json · forks (design 011 S3)', () => {
  it('canFork / forkReady (分歧三): the kind forks, so canFork holds from the binding on; forkReady is false until the trunk has a session id, true after its first turn; a `--fork-session` written in the user args is dropped — only a fork\'s child gets it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const recordPath = join(dir, 'record.json')
    const { backend, spawn: spawns, logs, sessions } = makeBackend(spawn)
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'echo', '--fork-session', '--record', recordPath])
    const session = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    assert.equal(backend.canFork?.('bot-1', 'room-1'), true, 'the kind supports forking: a trunk without its id is not "unsupported"')
    assert.equal(backend.forkReady?.('bot-1', 'room-1'), false, 'no session id yet: nothing to fork from (trunk-busy, not no-fork)')
    assert.equal(backend.forkReady?.('bot-1', 'room-other'), false, 'another room has no trunk')
    assert.equal(backend.forkReady?.('bot-2', 'room-1'), false, 'another bot has no trunk')

    const first = await session.deliver(turn('op-1', 'hello'), new AbortController().signal)
    assert.equal(first.text, 'Part one for hello', 'the trunk itself never forks')
    assert.equal(recorded(spawns, 0).argv.includes('--fork-session'), false, 'a user arg spelling the fork flag is the transport\'s, not the person\'s')
    assert.ok(logs.some((entry) => entry.event === 'backend.ownedFlagDropped' && entry.data.flag === '--fork-session'))
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.equal(backend.forkReady?.('bot-1', 'room-1'), true, 'the trunk binding holds the resume id now')
    assert.equal(backend.canFork?.('bot-1', 'room-1'), true)
  })

  it('a fork: `--resume <trunk id> --fork-session` on the trunk cwd, the init id stays out of the row, two children in parallel, the fork answers its own turn and its child exits with it', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const recordPath = join(dir, 'record.json')
    const tokens: string[] = []
    const revoked: string[] = []
    const { backend, spawn: spawns, logs, sessions } = makeBackend(spawn, {
      issueToken: () => { const token = `tk-${String(tokens.length + 1).padStart(3, '0')}`; tokens.push(token); return token },
      revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'trunk-hang', '--record', recordPath])
    const trunkSink = makeSink()
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, trunkSink)
    const trunkTurn = trunk.deliver(turn('op-1', 'take your time'), new AbortController().signal)
    void trunkTurn.catch(() => undefined)
    await until(() => sessions.length, (count) => count === 1, 'the trunk\'s init')
    assert.deepEqual(sessions, ['sess-fresh-1'])

    const forkSink = makeSink()
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, forkSink)
    assert.equal(spawns.calls.length, 2, 'the fork is a second child, spawned by the open')
    const spec = spawns.calls[1]?.spec
    assert.ok(spec !== undefined)
    assert.equal(spec.cwd, dir, 'N5: the fork runs on the trunk\'s cwd')
    const resumeAt = spec.argv.indexOf('--resume')
    assert.ok(resumeAt > 0 && spec.argv[resumeAt + 1] === 'sess-fresh-1', 'the trunk\'s session id is what the fork resumes')
    assert.equal(spec.argv[resumeAt + 2], '--fork-session', 'and the fork flag follows it')
    assert.equal(spec.argv.filter((arg) => arg === '--fork-session').length, 1)
    assert.equal(spec.env?.[CLI_ENV.botId], 'bot-1')
    assert.equal(spawns.calls[0]?.child.exitCode, null, 'the trunk\'s child is still running: two children in parallel')
    assert.ok(logs.some((entry) => entry.event === 'backend.spawn' && entry.data.fork === true))
    assert.ok(logs.some((entry) => entry.event === 'backend.fork' && entry.data.turnOpId === 'op-2'))

    const output = await fork.deliver(turn('op-2', 'fork me'), new AbortController().signal)
    assert.equal(output.text, 'Fork reply for fork me')
    const message = JSON.parse(recorded(spawns, 1).stdinLines[0] as string) as { session_id: string; message: { content: string } }
    assert.equal(message.session_id, 'sess-fresh-1-fork', 'the fork\'s message names the session its child runs on — the new one')
    assert.equal(message.message.content, 'fork me')
    assert.deepEqual(sessions, ['sess-fresh-1'], 'N4: the fork\'s id is never reported through onSession')
    assert.deepEqual(await backend.probeReply(bot, 'op-2'), { kind: 'text', text: 'Fork reply for fork me' }, 'the fork\'s reply is probe-readable like any turn')
    await until(() => spawns.calls[1]?.child.exitCode, (code) => code === 0, 'the fork child\'s exit')
    assert.ok(revoked.includes('tk-002'), 'the fork child\'s token went with it')
    assert.equal(spawns.calls[0]?.child.exitCode, null, 'the trunk is untouched by the fork ending')
    assert.ok(forkSink.activity.length > 0, 'the fork\'s frames are the fork sink\'s activity')

    await backend.disposeRoom!('bot-1', 'room-1')
    await assert.rejects(trunkTurn, (error: unknown) => error instanceof TurnCancelled && error.cause === 'session closed')
  })

  it('L2: a fork child that exits 1 before any init (a `--fork-session` the CLI refuses: an is_error result frame, no init) rejects the open with a retryable BackendOpenError carrying the reason; its child and token are gone, the row is untouched and the trunk goes on', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const tokens: string[] = []
    const revoked: string[] = []
    const { backend, spawn: spawns, sessions } = makeBackend(spawn, {
      issueToken: () => { const token = `tk-${String(tokens.length + 1).padStart(3, '0')}`; tokens.push(token); return token },
      revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'fork-refused'])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    assert.equal((await trunk.deliver(turn('op-1', 'hello'), new AbortController().signal)).text, 'Part one for hello', 'the trunk is not forking: the mode only bites under --fork-session')

    await assert.rejects(backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError)
      assert.equal(error.retryable, true, 'retryable: N11 marks the turn, not the key — the next fork may take')
      assert.match(error.message, /cannot fork session while it is in use/u, 'the stderr tail is the reason')
      return true
    })
    assert.equal(spawns.calls.length, 2)
    assert.equal(spawns.calls[1]?.child.exitCode, 1)
    assert.ok(revoked.includes('tk-002'), 'the refused child\'s token went with it')
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.equal((await trunk.deliver(turn('op-3', 'still here'), new AbortController().signal)).text, 'Part one for still here', 'the trunk keeps working after a refused fork')
    assert.deepEqual(sessions, ['sess-fresh-1'])
  })

  it('a real ccb-dev 2.7.1 fork prints no init until the first stdin message: open resolves after forkHandshakeMs, deliver writes the message, the run completes and the fork id stays out of the row (N4)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const recordPath = join(dir, 'record.json')
    const tokens: string[] = []
    const revoked: string[] = []
    const { backend, spawn: spawns, sessions } = makeBackend(spawn, {
      limits: { ...LIMITS, forkHandshakeMs: 300 },
      issueToken: () => { const token = `tk-${String(tokens.length + 1).padStart(3, '0')}`; tokens.push(token); return token },
      revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    // `fork-late-init` only bites under `--fork-session`: the trunk is a plain echo child and its turn gives the fork an id.
    const bot = botFor(['--mode', 'fork-late-init', '--record', recordPath])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    assert.equal((await trunk.deliver(turn('op-1', 'hello'), new AbortController().signal)).text, 'Part one for hello')
    const started = Date.now()
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, makeSink())
    assert.ok(Date.now() - started >= 250, 'the quiet window, not an init frame, settled the open')
    assert.ok(!gone(spawns.calls[1]), 'the live child was accepted and is reading stdin')
    const output = await fork.deliver(turn('op-2', 'fork me'), new AbortController().signal)
    assert.equal(output.text, 'Fork reply for fork me')
    const message = JSON.parse(recorded(spawns, 1).stdinLines[0] as string) as { session_id?: string; message: { content: string } }
    assert.equal(message.message.content, 'fork me')
    assert.equal('session_id' in message, false, 'accepted before any init frame: the message names no session id (the child was spawned with --resume)')
    assert.deepEqual(sessions, ['sess-fresh-1'], 'N4: the late init id is never reported through onSession')
    await until(() => spawns.calls[1]?.child.exitCode, (code) => code === 0, 'the fork child\'s exit')
    assert.ok(revoked.includes('tk-002'), 'the fork child\'s token went with it')
  })

  it('forkHandshakeMs accepts a child that never prints an init but is still alive past the window (it is reading stdin); cancelling before any deliver ends it and its token', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const tokens: string[] = []
    const revoked: string[] = []
    const { backend, spawn: spawns, sessions } = makeBackend(spawn, {
      limits: { ...LIMITS, forkHandshakeMs: 300 },
      issueToken: () => { const token = `tk-${String(tokens.length + 1).padStart(3, '0')}`; tokens.push(token); return token },
      revokeToken: (token) => { revoked.push(token) },
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    // The trunk under `fork-silent` is a plain echo child (the mode only bites under `--fork-session`): its turn gives the fork an id.
    const bot = botFor(['--mode', 'fork-silent'])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    assert.equal((await trunk.deliver(turn('op-1', 'hello'), new AbortController().signal)).text, 'Part one for hello')
    const started = Date.now()
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, makeSink())
    assert.ok(Date.now() - started >= 250, 'the quiet window, not the child\'s exit, settled the open')
    assert.ok(!gone(spawns.calls[1]), 'the silent child was accepted alive')
    await fork.cancel('test done')
    assert.ok(gone(spawns.calls[1]), 'the cancelled fork child ended')
    assert.ok(revoked.includes('tk-002'), 'and its token went with it')
    assert.deepEqual(sessions, ['sess-fresh-1'])
    assert.equal((await trunk.deliver(turn('op-3', 'still here'), new AbortController().signal)).text, 'Part one for still here')
  })

  it('a fork whose handshake is settled by an init frame leaves no timer behind: the forkHandshakeMs bound is cleared on the winning branch, so a ref\'d Timeout does not accumulate per fork', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    // A long bound: a leaked one would be a ref'd 60 s Timeout, visible to `getActiveResourcesInfo` for the whole test. The exit-grace
    // race of every child (`index.ts` `startChild`, `sleep(exitGraceMs)`) is a ref'd timer too, so it is shortened and waited out on both
    // sides of the measurement — the delta then names the handshake timer alone.
    const { backend, spawn: spawns } = makeBackend(spawn, { limits: { ...LIMITS, forkHandshakeMs: 60_000, exitGraceMs: 30 } })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const timeouts = (): number => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length
    const settle = async (): Promise<void> => { await sleep(80); await new Promise((resolve) => { setImmediate(resolve) }) }
    const bot = botFor(['--mode', 'echo'])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    await trunk.deliver(turn('op-1', 'hello'), new AbortController().signal)
    await settle()
    // The control: this process after a trunk turn and before any fork. Earlier cases in the file may still hold timers of
    // their own, so the claim is the delta — without a fork it is 0 (the trunk's idle timers are unref'd), with the leak +1 per fork.
    const before = timeouts()
    for (const opId of ['op-2', 'op-3']) {
      const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: opId } }, makeSink())
      assert.equal((await fork.deliver(turn(opId, 'fork me'), new AbortController().signal)).text, 'Fork reply for fork me')
    }
    await until(() => spawns.calls.slice(1).every((call) => call.child.exitCode === 0), (all) => all, 'the fork children\'s exits')
    await settle()
    assert.equal(timeouts(), before, 'no Timeout survives the handshake')
  })

  it('L20: a fork asked for another cwd than the trunk\'s is refused for good (the CLI exits 1 on a cross-cwd fork), before any child', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const { backend, spawn: spawns } = makeBackend(spawn)
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'echo'])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    await trunk.deliver(turn('op-1', 'hello'), new AbortController().signal)
    await assert.rejects(backend.open({ bot, roomId: 'room-1', cwd: '/tmp', fork: { turnOpId: 'op-2' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError && error.retryable === false)
      assert.match(error.message, /must run on the trunk session's cwd/u)
      return true
    })
    assert.equal(spawns.calls.length, 1, 'nothing was spawned')
    await assert.rejects(backend.open({ bot, roomId: 'room-none', cwd: dir, fork: { turnOpId: 'op-3' } }, makeSink()), (error: unknown) => {
      assert.ok(error instanceof BackendOpenError && error.retryable === false)
      assert.match(error.message, /no live .* session in room room-none/u)
      return true
    })
  })

  it('disposeRoom ends a running fork with its trunk (L8): both turns cancel, both children are terminated; a fork cancelled before any deliver ends the same way (L9)', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const { backend, spawn: spawns, sessions } = makeBackend(spawn)
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'hang'])
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, makeSink())
    const trunkTurn = trunk.deliver(turn('op-1', 'hold'), new AbortController().signal)
    void trunkTurn.catch(() => undefined)
    await until(() => sessions.length, (count) => count === 1, 'the trunk\'s init')
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, makeSink())
    const forkTurn = fork.deliver(turn('op-2', 'hold too'), new AbortController().signal)
    void forkTurn.catch(() => undefined)
    await until(() => spawns.calls[1]?.child.pid, (pid) => pid !== undefined, 'the fork child')
    assert.equal(spawns.calls.length, 2)
    // L9: a second fork opened and cancelled before its deliver — its child is waiting for a message that never comes.
    const idleFork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-3' } }, makeSink())
    await idleFork.cancel('session forgotten')
    assert.ok(gone(spawns.calls[2]), 'the idle fork child ended')
    await assert.rejects(idleFork.deliver(turn('op-3', 'late'), new AbortController().signal), (error: unknown) => error instanceof TurnCancelled && error.cause === 'session forgotten')

    await backend.disposeRoom!('bot-1', 'room-1')
    await assert.rejects(trunkTurn, (error: unknown) => error instanceof TurnCancelled && error.cause === 'session closed')
    await assert.rejects(forkTurn, (error: unknown) => error instanceof TurnCancelled && error.cause === 'session closed')
    assert.ok((spawns.calls[0]?.terminates ?? 0) >= 1 && (spawns.calls[1]?.terminates ?? 0) >= 1, 'both children went through the ladder')
    assert.ok(gone(spawns.calls[1]), 'the fork child is gone')
  })

  it('N6: a fork child\'s permission request reaches the fork\'s own sink and turn, the trunk\'s reaches the trunk — the token names the fork turn', async (t: TestContext) => {
    const host = await startPromptHost(async (botId, request) => backend.prompt(botId, request as PromptRequestInfo))
    t.after(() => host.close())
    const spawn = createNodeSpawn()
    const dir = mkdtempSync(join(tmpdir(), 'br-stream-json-fork-'))
    const backend = createClaudeStreamJsonBackend({
      spawn, readSoul: async () => SOUL, limits: LIMITS, knownSession: () => undefined,
      env: () => ({ [CLI_ENV.url]: host.origin }),
      issueToken: (identity) => host.issueToken(identity.botId, identity.dispatchId, identity.turnOpId),
      revokeToken: (token) => host.revokeToken(token),
      forwardStderr: () => undefined,
    })
    t.after(() => backend.dispose())
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bot = botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([BASH])])
    const trunkSink = makeSink()
    trunkSink.nextApproval = async () => 'rejected'
    const trunk = await backend.open({ bot, roomId: 'room-1', cwd: dir }, trunkSink)
    const trunkTurn = trunk.deliver(turn('op-1', 'hold'), new AbortController().signal)
    void trunkTurn.catch(() => undefined)
    await until(() => trunkSink.approvals.length, (count) => count === 1, 'the trunk\'s request')
    assert.equal(trunkSink.approvals[0]?.turnOpId, 'op-1')

    const forkSink = makeSink()
    forkSink.nextApproval = async () => 'rejected'
    const fork = await backend.open({ bot, roomId: 'room-1', cwd: dir, fork: { turnOpId: 'op-2' } }, forkSink)
    const forkTurn = fork.deliver(turn('op-2', 'fork me'), new AbortController().signal)
    await until(() => forkSink.approvals.length, (count) => count === 1, 'the fork\'s request')
    assert.equal(forkSink.approvals[0]?.turnOpId, 'op-2', 'the card belongs to the fork\'s turn')
    assert.equal(trunkSink.approvals.length, 1, 'the trunk saw no second request')
    const output = await forkTurn
    assert.match(output.text, /the human rejected the request/u, 'the fork child got its own deny')
    assert.equal(spawn.calls[1]?.child.exitCode, 0)
    await backend.disposeRoom!('bot-1', 'room-1')
    await trunkTurn.catch(() => undefined)
  })
})
