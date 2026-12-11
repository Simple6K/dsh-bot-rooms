/**
 * S3 · real `ccb-dev` through `backends/claude-stream-json` (no dsh): a first turn (PONG + the
 * `system/init` session id through `onSession`), a resumed second turn on the same bot (the argv
 * carries `--resume <that id>` and the agent remembers), the persona in `--append-system-prompt`
 * (SOUL), and the S2 question round trip over the real prompt channel — the agent asks through
 * `AskUserQuestion`, the bundled MCP server forwards it to the `prompt` verb on a real loopback
 * socket, the test's sink picks the first option, and the reply shows the answer was received.
 *
 * Every turn is bounded (task: ≤ 120 s). The CLI is located on the PATH at run time; absent →
 * `it.skip` with the reason printed, so the suite stays portable. Anything token-shaped a real
 * agent prints is masked before it reaches a failure message.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { createClaudeStreamJsonBackend, type ClaudeStreamJsonBackendOptions, type PromptRequestInfo } from '../../host/backends/claude-stream-json/index.ts'
import type { ApprovalOutcome, ApprovalRequest, BackendSink, QuestionOutcome, QuestionRequest } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { startPromptHost, type PromptHost } from '../backends/helpers/prompt-host.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { bounded, findCli, freshCwd, mask } from './helpers/real-cli.ts'

const CLI = 'ccb-dev'

/** The CLI on this machine right now (undefined → every case skips). */
const cli = findCli(CLI)
const skipReason = cli === undefined ? `${CLI} is not on the PATH` : undefined

interface RecordingSink extends BackendSink {
  readonly questions: QuestionRequest[]
  readonly approvals: ApprovalRequest[]
  /** What the next question card answers (default: the first option of every question). */
  answerWith: (request: QuestionRequest) => QuestionOutcome
}

function makeSink(): RecordingSink {
  const sink = {
    questions: [] as QuestionRequest[],
    approvals: [] as ApprovalRequest[],
    answerWith: (request: QuestionRequest): QuestionOutcome => ({ kind: 'answered', choices: request.questions.map((question) => [question.options[0] ?? '']) }),
    onStatus: (): void => undefined,
    onApproval: (request: ApprovalRequest): Promise<ApprovalOutcome> => { sink.approvals.push(request); return Promise.resolve('rejected' as const) },
    onProgress: async (): Promise<void> => undefined,
    onQuestion: (request: QuestionRequest): Promise<QuestionOutcome> => { sink.questions.push(request); return Promise.resolve(sink.answerWith(request)) },
  }
  return sink
}

interface Rig {
  readonly backend: ReturnType<typeof createClaudeStreamJsonBackend>
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly sessions: Array<{ readonly botId: string; readonly sessionId: string }>
  readonly logs: string[]
  readonly host: PromptHost
}

/**
 * The stream-json backend over the real CLI with the `prompt` verb behind a real socket (the way
 * the bundled MCP server reaches it): every log line and every stderr chunk is masked.
 */
async function buildRig(t: TestContext, soul: string, extra: Partial<ClaudeStreamJsonBackendOptions> = {}): Promise<Rig> {
  const spawn = createNodeSpawn()
  const sessions: Array<{ readonly botId: string; readonly sessionId: string }> = []
  const logs: string[] = []
  let backend: ReturnType<typeof createClaudeStreamJsonBackend> | undefined
  const host = await startPromptHost(async (botId, request) => {
    // The verb is registered before the backend exists; a child can only call it once a turn runs.
    const live = backend as ReturnType<typeof createClaudeStreamJsonBackend> | undefined
    return live === undefined ? { behavior: 'deny', message: 'no backend' } : live.prompt(botId, request as PromptRequestInfo)
  })
  t.after(() => host.close())
  backend = createClaudeStreamJsonBackend({
    spawn,
    readSoul: async () => soul,
    readMemory: async () => '',
    knownSession: (botId) => sessions.find((entry) => entry.botId === botId)?.sessionId,
    onSession: (botId, sessionId) => { if (!sessions.some((entry) => entry.botId === botId && entry.sessionId === sessionId)) sessions.push({ botId, sessionId }) },
    issueToken: (identity) => host.issueToken(identity.botId),
    revokeToken: (token) => host.revokeToken(token),
    env: () => ({ [CLI_ENV.url]: host.origin }),
    limits: { exitGraceMs: 10_000, terminateGraceMs: 5_000, idleDisposeMs: 60_000, promptWaitMs: 100_000 },
    log: (event, data) => { logs.push(mask(`${event} ${JSON.stringify(data)}`)) },
    forwardStderr: (chunk) => { const text = mask(chunk.trim()); if (text.length > 0) logs.push(`[stderr] ${text}`) },
    ...extra,
  })
  t.after(() => backend?.dispose())
  return { backend, spawn, sessions, logs, host }
}

const botFor = (cwd: string): Bot => ({
  id: 'bot-real-ccb', name: 'Marlo', avatarColor: '#101010', homeDir: join(cwd, 'home'), workingDirs: [cwd], paused: false,
  agent: { kind: 'ccb-dev', command: CLI, args: [] },
})

const turn = (operationId: string, body: string) => ({ operationId, trigger: { kind: 'post' as const, postId: 'p1', roomId: 'room-1' }, body, catchUp: '' })

const argvOf = (spawn: ReturnType<typeof createNodeSpawn>, index: number): readonly string[] => spawn.calls[index]?.spec.argv ?? []

describe('real CLI · ccb-dev through claude-stream-json', { skip: skipReason }, () => {
  it(`first turn: "Reply with exactly: PONG" → the reply contains PONG and onSession receives the init session id (${CLI} ${cli?.version ?? ''})`, async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ccb-')
    const { backend, sessions, logs } = await buildRig(t, '')
    const session = await backend.open({ bot: botFor(cwd), cwd }, makeSink())
    const output = await bounded(() => session.deliver(turn('op-1', 'Reply with exactly: PONG'), new AbortController().signal), 'turn 1')
    assert.ok(output.text.length > 0, 'the agent replied with text')
    assert.match(output.text, /PONG/u, `reply contains PONG: ${JSON.stringify(mask(output.text))}`)
    assert.equal(sessions.length, 1, `onSession was called exactly once: ${JSON.stringify(sessions)}`)
    assert.match(sessions[0]?.sessionId ?? '', /^[0-9a-f-]{36}$/u, 'the session id is the CLI\'s UUID from system/init')
    assert.ok(logs.some((line) => line.startsWith('backend.result ') && line.includes('"isError":false')), `a successful result frame was logged: ${logs.join(' | ')}`)
    t.diagnostic(`turn 1 reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })

  it('second turn on the same bot: "What did I just ask you?" → resumed (--resume <first session id>) and the agent remembers the first prompt', async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ccb-')
    const { backend, spawn, sessions, logs } = await buildRig(t, '')
    const session = await backend.open({ bot: botFor(cwd), cwd }, makeSink())
    await bounded(() => session.deliver(turn('op-1', 'Reply with exactly: PONG'), new AbortController().signal), 'turn 1')
    const firstId = sessions[0]?.sessionId
    assert.ok(firstId !== undefined, 'the first turn published a session id')
    const output = await bounded(() => session.deliver(turn('op-2', 'What did I just ask you? Answer in one short sentence.'), new AbortController().signal), 'turn 2')
    const argv = argvOf(spawn, 1)
    const resumeAt = argv.indexOf('--resume')
    assert.ok(resumeAt !== -1, `the second child is started with --resume: ${argv.join(' ')}`)
    assert.equal(argv[resumeAt + 1], firstId, '--resume carries the session id the first turn published')
    assert.equal(sessions.length, 1, 'the resumed init repeats the same id, so onSession is not called again')
    assert.match(output.text, /PONG/iu, `the reply recalls the first prompt: ${JSON.stringify(mask(output.text))}`)
    assert.ok(logs.some((line) => line.startsWith('backend.spawn ') && line.includes('"resumed":true')), 'the second spawn is logged as a resume')
    t.diagnostic(`turn 2 reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })

  it('persona: SOUL "You always end replies with the word MARLO" → the reply ends with MARLO', async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ccb-')
    const SOUL = 'You always end replies with the word MARLO.'
    const { backend, spawn } = await buildRig(t, SOUL)
    const session = await backend.open({ bot: botFor(cwd), cwd }, makeSink())
    // A real model obeys a persona with high but not certain probability (one run ended in "room"): the
    // assertion is on the last word, and up to three bounded turns are tried before it is called a failure.
    const lastWordOf = (text: string): string => text.trim().split(/\s+/u).at(-1)?.replace(/[.!?,;:*"'`]/gu, '') ?? ''
    const replies: string[] = []
    let output: { readonly text: string } | undefined
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const result = await bounded(() => session.deliver(turn(`op-persona-${String(attempt)}`, 'Introduce yourself to the room in one short sentence.'), new AbortController().signal), `persona turn ${String(attempt)}`)
      replies.push(mask(result.text))
      if (lastWordOf(result.text).toUpperCase() === 'MARLO') { output = result; break }
      t.diagnostic(`persona attempt ${String(attempt)} did not end with MARLO: ${JSON.stringify(mask(result.text).slice(0, 200))}`)
    }
    const firstArgv = argvOf(spawn, 0)
    const personaAt = firstArgv.indexOf('--append-system-prompt')
    assert.ok(personaAt !== -1 && (firstArgv[personaAt + 1] ?? '').startsWith(SOUL), 'the SOUL is at the head of --append-system-prompt on every turn')
    assert.ok(output !== undefined, `none of 3 turns ended with MARLO: ${JSON.stringify(replies)}`)
    assert.equal(lastWordOf(output.text).toUpperCase(), 'MARLO', `the reply ends with MARLO: ${JSON.stringify(mask(output.text))}`)
    t.diagnostic(`persona reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })

  it('question round trip: AskUserQuestion → the sink receives red / blue, picks the first → the reply reflects "red"', async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ccb-')
    const { backend, host, logs } = await buildRig(t, '')
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(cwd), cwd }, sink)
    const output = await bounded(() => session.deliver(
      turn('op-q', 'Use the AskUserQuestion tool to ask me: red or blue? Options "Red" and "Blue". After I answer, reply with exactly one line: "I picked <answer>". Do not answer for me.'),
      new AbortController().signal,
    ), 'question turn')
    assert.equal(sink.questions.length, 1, `exactly one question reached the sink: ${JSON.stringify(sink.questions.map((q) => ({ title: q.title, prompts: q.questions.map((question) => question.prompt) })))}`)
    const raised = sink.questions[0]!
    assert.equal(raised.toolName, 'AskUserQuestion')
    const options = raised.questions[0]!.options.map((option) => option.toLowerCase())
    assert.ok(options.includes('red') && options.includes('blue'), `the options red and blue arrived: ${JSON.stringify(options)}`)
    assert.ok(host.seen.length >= 1, 'the bundled MCP server forwarded the request to the prompt verb over the socket')
    assert.match(output.text, /red/iu, `the final reply reflects the picked answer: ${JSON.stringify(mask(output.text))}`)
    assert.ok(logs.some((line) => line.startsWith('backend.prompt ') && line.includes('"question":true')), `the question was logged: ${logs.join(' | ')}`)
    t.diagnostic(`question reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })
})
