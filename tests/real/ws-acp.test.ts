/**
 * S3 · real `ws acp` through `backends/cli-acp` (command `ws`, args `['acp']`; no dsh): the ACP
 * handshake the adapter performs (`initialize` → `session/new`), a first turn that answers PONG,
 * and a continued second turn — the backend is torn down and rebuilt with the first turn's session
 * id as `knownSession`, so the second handshake goes `session/load` and the agent remembers.
 *
 * `ws acp --help` (read before writing this file): `--cwd` defaults to the current directory (so
 * the spawn passes cwd explicitly), `--port` / `--hostname` are for the embedded HTTP server, not
 * the stdio ACP stream; there is no session flag — continuing a session is `session/load` |
 * `session/resume` on the protocol, which is exactly the adapter's S7-2 handshake.
 *
 * Every turn is bounded (task: ≤ 120 s). The CLI is located on the PATH at run time; absent →
 * `it.skip` with the reason printed. Two states of this machine's `ws` make a turn impossible
 * although the adapter is right, and both skip with the reason rather than pass falsely:
 *   - no login: `ws acp` advertises `authMethods: [{id:'workspace-login', name, description}]` with
 *     no `type`, which ACP 1.4 reads as an *agent* method ("When no `type` is present, the method is
 *     treated as `agent`", `@agentclientprotocol/sdk` `types.gen.d.ts:2219`), so the adapter sends
 *     `authenticate` — and `ws` answers `-32603 "Authentication not implemented"`;
 *   - no usable model: the Midea WorkSpace build fetches its model allow-list from intranet hosts;
 *     when that fails every prompt ends with "The selected model is unavailable".
 * Anything token-shaped a real agent prints is masked before it reaches a failure message.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { createCliAcpBackend } from '../../host/backends/cli-acp/index.ts'
import type { ApprovalOutcome, ApprovalRequest, BackendSink } from '../../host/ports.ts'
import { BackendOpenError, TurnFailed } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { bounded, findCli, freshCwd, mask } from './helpers/real-cli.ts'

const CLI = 'ws'
const CLI_ARGS = ['acp']
/** What the Midea WorkSpace build says when its model allow-list could not be fetched (seen on this machine). */
const MODEL_UNAVAILABLE = 'The selected model is unavailable'
/** What `ws acp` answers `authenticate` with while it has no login (it advertises a `workspace-login` method with no `type`, i.e. an agent method per ACP 1.4, then rejects the call). */
const AUTH_NOT_IMPLEMENTED = 'Authentication not implemented'

/** The CLI on this machine right now (undefined → every case skips). */
const cli = findCli(CLI)
const skipReason = cli === undefined ? `${CLI} is not on the PATH` : undefined

/** The two ways a `ws` on this machine cannot serve a turn although the adapter is right: no login, or no usable model. */
const environmentLimit = (error: unknown): string | undefined => {
  if (error instanceof BackendOpenError && error.kind === 'config' && error.message.includes(AUTH_NOT_IMPLEMENTED)) {
    return `${CLI} advertises a login method it answers with '${AUTH_NOT_IMPLEMENTED}' (${CLI} has no login on this machine; the adapter's authenticate is the ACP 1.4 reading of a method with no type)`
  }
  if (error instanceof TurnFailed && error.reason.includes(MODEL_UNAVAILABLE)) return `${CLI} has no usable model on this machine (${MODEL_UNAVAILABLE})`
  return undefined
}

function makeSink(): BackendSink & { readonly approvals: ApprovalRequest[] } {
  const approvals: ApprovalRequest[] = []
  return {
    approvals,
    onStatus: (): void => undefined,
    // Nothing is ever allowed without a human; a real agent that asks gets a rejection and must cope.
    onApproval: (request: ApprovalRequest): Promise<ApprovalOutcome> => { approvals.push(request); return Promise.resolve('rejected' as const) },
    onProgress: async (): Promise<void> => undefined,
  }
}

interface Rig {
  readonly backend: ReturnType<typeof createCliAcpBackend>
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly sessions: Array<{ readonly botId: string; readonly sessionId: string }>
  readonly logs: string[]
}

function buildRig(t: TestContext, known: ReadonlyMap<string, string>): Rig {
  const spawn = createNodeSpawn()
  const sessions: Array<{ readonly botId: string; readonly sessionId: string }> = []
  const logs: string[] = []
  const backend = createCliAcpBackend({
    spawn,
    readSoul: async () => 'You are Ada, a terse assistant.',
    readMemory: async () => '',
    knownSession: (botId) => known.get(botId),
    onSession: (botId, _roomId, sessionId) => { sessions.push({ botId, sessionId }) },
    limits: { handshakeTimeoutMs: 60_000, idleDisposeMs: 60_000, eofGraceMs: 3_000, terminateGraceMs: 3_000 },
    log: (event, data) => { logs.push(mask(`${event} ${JSON.stringify(data)}`)) },
  })
  t.after(() => backend.dispose())
  return { backend, spawn, sessions, logs }
}

const botFor = (cwd: string): Bot => ({
  id: 'bot-real-ws', name: 'Ada', avatarColor: '#101010', homeDir: join(cwd, 'home'), workingDirs: [cwd], paused: false,
  agent: { kind: 'cli-acp', command: CLI, args: [...CLI_ARGS] },
})

const turn = (operationId: string, body: string) => ({ operationId, trigger: { kind: 'post' as const, postId: 'p1', roomId: 'room-1' }, body, catchUp: '' })

/** Runs `work`; an environment limit of this machine's `ws` skips the test with the reason, anything else is thrown. */
async function orSkip<T>(t: TestContext, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work()
  } catch (error) {
    const limit = environmentLimit(error)
    if (limit !== undefined) { t.skip(limit); return undefined }
    throw error
  }
}

describe('real CLI · ws acp through cli-acp', { skip: skipReason }, () => {
  it(`first turn: initialize → session/new → "Reply with exactly: PONG" → PONG; onSession gets the session id (${CLI} ${cli?.version ?? ''})`, async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ws-')
    const rig = buildRig(t, new Map())
    const session = await orSkip(t, () => bounded(() => rig.backend.open({ bot: botFor(cwd), cwd }, makeSink()), 'open (initialize → session/new)'))
    if (session === undefined) return
    const output = await orSkip(t, () => bounded(() => session.deliver(turn('op-1', 'Reply with exactly: PONG'), new AbortController().signal), 'turn 1'))
    if (output === undefined) return
    const spec = rig.spawn.calls[0]?.spec
    assert.ok(spec !== undefined, 'the agent was spawned')
    assert.equal(spec.cwd, cwd, 'cwd is passed explicitly (ws acp defaults --cwd to the current directory)')
    assert.deepEqual(spec.argv, [CLI, ...CLI_ARGS], 'argv is exactly the configured command and args')
    assert.equal(rig.sessions.length, 1, `onSession was called once with the new session: ${JSON.stringify(rig.sessions)}`)
    assert.ok((rig.sessions[0]?.sessionId.length ?? 0) > 0, 'the session id is non-empty')
    assert.ok(rig.logs.some((line) => line.startsWith('backend.open ')), `the handshake completed: ${rig.logs.join(' | ')}`)
    assert.match(output.text, /PONG/u, `reply contains PONG: ${JSON.stringify(mask(output.text))}`)
    t.diagnostic(`turn 1 reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })

  it('second turn: the backend is rebuilt with the first session id → session/load resumes it and the agent remembers the first prompt', async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ws-')
    const first = buildRig(t, new Map())
    const firstSession = await orSkip(t, () => bounded(() => first.backend.open({ bot: botFor(cwd), cwd }, makeSink()), 'open 1'))
    if (firstSession === undefined) return
    const firstTurn = await orSkip(t, () => bounded(() => firstSession.deliver(turn('op-1', 'Reply with exactly: PONG'), new AbortController().signal), 'turn 1'))
    if (firstTurn === undefined) return
    const sessionId = first.sessions[0]?.sessionId
    assert.ok(sessionId !== undefined, 'the first open published a session id')
    // A new backend over the same cwd knows the session: the second process must load it (S7-2 handshake).
    await first.backend.dispose()
    const known = new Map([[botFor(cwd).id, sessionId]])
    const second = buildRig(t, known)
    const session = await orSkip(t, () => bounded(() => second.backend.open({ bot: botFor(cwd), cwd }, makeSink()), 'open 2 (session/load)'))
    if (session === undefined) return
    const output = await orSkip(t, () => bounded(() => session.deliver(turn('op-2', 'What did I just ask you? Answer in one short sentence.'), new AbortController().signal), 'turn 2'))
    if (output === undefined) return
    assert.equal(second.sessions[0]?.sessionId, sessionId, 'the loaded session id is the one the first turn published')
    assert.ok(second.logs.some((line) => line.includes('backend.sessionReloadFailed') || line.includes('backend.sessionResumeFailed')) === false, `session/load did not fall back: ${second.logs.join(' | ')}`)
    assert.match(output.text, /PONG/iu, `the reply recalls the first prompt: ${JSON.stringify(mask(output.text))}`)
    t.diagnostic(`turn 2 reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })
})
