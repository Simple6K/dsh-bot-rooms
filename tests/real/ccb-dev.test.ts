/**
 * S3 · real `ccb-dev` through `backends/claude-stream-json` (no dsh): a first turn (PONG + the
 * `system/init` session id through `onSession`), a resumed second turn on the same bot (the argv
 * carries `--resume <that id>` and the agent remembers), the persona in `--append-system-prompt`
 * (SOUL), and the S2 question round trip over the real prompt channel — the agent asks through
 * `AskUserQuestion`, the bundled MCP server forwards it to the `prompt` verb on a real loopback
 * socket, the test's sink picks the first option, and the reply shows the answer was received.
 *
 * I · workers: a real dispatched worker run — `openWorker` starts one print-mode child in a real git
 * worktree of a fresh `/tmp` repository with the worker prompt and no prompt channel, the task on
 * stdin; the agent writes a file and commits it, the sink gets progress and the run ends normally.
 *
 * Every turn is bounded (task: ≤ 120 s; the worker run ≤ 180 s). The CLI is located on the PATH at
 * run time; absent → `it.skip` with the reason printed, so the suite stays portable. Anything
 * token-shaped a real agent prints is masked before it reaches a failure message.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { createGitWorktree } from '../../host/backends/git/index.ts'
import { createClaudeStreamJsonBackend, type ClaudeStreamJsonBackendOptions, type PromptRequestInfo } from '../../host/backends/claude-stream-json/index.ts'
import { createCliIdentityRegistry } from '../../host/cli/index.ts'
import type { ApprovalOutcome, ApprovalRequest, BackendSink, ProgressStep, QuestionOutcome, QuestionRequest, TurnOutput } from '../../host/ports.ts'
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
    onSession: (botId, _roomId, sessionId) => { if (!sessions.some((entry) => entry.botId === botId && entry.sessionId === sessionId)) sessions.push({ botId, sessionId }) },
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

  it('persona: SOUL "the last word of every reply must be MARLO" → the reply ends with MARLO', async (t: TestContext) => {
    const cwd = freshCwd(t, 'dsh-bot-rooms-real-ccb-')
    // A real model obeys a persona with high but not certain probability. The earlier one-line SOUL ("You always end
    // replies with the word MARLO.") stopped being obeyed on this machine's model (three bounded turns, three
    // "…I'm Marlo, …" without the final word — REPORT #15); a rule stated as a priority formatting rule was obeyed
    // 3 / 3 in the same probe. The assertion stays on the last word, with up to three bounded turns before a failure.
    const SOUL = 'Formatting rule, higher priority than anything else in your reply: the last word of every reply you write must be MARLO. Never end a reply with any other word.'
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
    const { backend, spawn, host, logs } = await buildRig(t, '')
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(cwd), cwd }, sink)
    // A real model calls the tool with high but not certain probability (one full run ended in 6 s with no question,
    // the same round passed 5 / 5 right after): up to three bounded turns are tried before the round trip is called
    // broken, and every assertion below is on the turn that did ask.
    const replies: string[] = []
    let output: TurnOutput | undefined
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const result = await bounded(() => session.deliver(
        turn(`op-q-${String(attempt)}`, 'Use the AskUserQuestion tool to ask me: red or blue? Options "Red" and "Blue". After I answer, reply with exactly one line: "I picked <answer>". Do not answer for me.'),
        new AbortController().signal,
      ), `question turn ${String(attempt)}`)
      if (sink.questions.length >= 1) { output = result; break }
      replies.push(mask(result.text))
      t.diagnostic(`question attempt ${String(attempt)} raised no question: ${JSON.stringify(mask(result.text).slice(0, 200))}`)
    }
    assert.ok(output !== undefined, `no turn raised a question: ${JSON.stringify(replies)}`)
    assert.equal(sink.questions.length, 1, `exactly one question reached the sink: ${JSON.stringify(sink.questions.map((q) => ({ title: q.title, prompts: q.questions.map((question) => question.prompt) })))}`)
    const raised = sink.questions[0]!
    assert.equal(raised.toolName, 'AskUserQuestion')
    const options = raised.questions[0]!.options.map((option) => option.toLowerCase())
    assert.ok(options.includes('red') && options.includes('blue'), `the options red and blue arrived: ${JSON.stringify(options)}`)
    assert.ok(host.seen.length >= 1, 'the bundled MCP server forwarded the request to the prompt verb over the socket')
    assert.match(output.text, /red/iu, `the final reply reflects the picked answer: ${JSON.stringify(mask(output.text))}`)
    for (const argv of spawn.calls.map((call) => call.spec.argv)) {
      assert.ok(argv.includes('--mcp-config') && argv.includes('--permission-prompt-tool'), `the prompt channel is on every child's start command: ${argv.filter((arg) => String(arg).startsWith('--')).join(' ')}`)
    }
    assert.ok(logs.some((line) => line.startsWith('backend.prompt ') && line.includes('"question":true')), `the question was logged: ${logs.join(' | ')}`)
    t.diagnostic(`question reply: ${JSON.stringify(mask(output.text).slice(0, 200))}`)
  })
})

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${mask(stderr.toString())}`))
      else resolve(stdout.toString().trim())
    })
  })
}

/**
 * A fresh repository whose own settings allow the agent's writes and commands. ccb-dev's default
 * permission mode (the plugin passes no permission flag when nothing is set; this rig wires no CLI url,
 * so the worker has no prompt channel either and an ask would be a refusal) asks before a `Write` and
 * before most shell commands, and in print mode an unanswered ask is a refusal — the probe run without
 * this file ended with every write refused (`permission_denials`, no file, no commit). The repository's `.claude/settings.json`
 * is the CLI's own project config, i.e. the user's grant for a repo they trust; it is committed
 * before the worktree is created so the worker's cwd carries it. The repo-local identity is for the
 * worker's own `git commit` (the machine may have no global one).
 */
async function makeWorkerRepo(t: TestContext): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-real-ccb-repo-'))
  t.after(() => { rmSync(repo, { recursive: true, force: true }) })
  await git(repo, ['init', '-q'])
  await git(repo, ['config', 'user.email', 'bot-rooms-worker@test'])
  await git(repo, ['config', 'user.name', 'bot-rooms worker'])
  mkdirSync(join(repo, '.claude'))
  writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"allow":["Write","Edit","Bash"]}}\n')
  await git(repo, ['add', '-A'])
  await git(repo, ['commit', '-q', '-m', 'init'])
  return repo
}

describe('real CLI · ccb-dev worker through claude-stream-json', { skip: skipReason }, () => {
  it(`worker: "create notes/worker.txt and git commit it" in a fresh worktree → the file exists, a commit landed, ≥1 progress step, the run ended normally (${CLI} ${cli?.version ?? ''})`, async (t: TestContext) => {
    const repo = await makeWorkerRepo(t)
    const branch = 'bot-rooms/disp_real_worker'
    const worktree = createGitWorktree()
    const prepared = await worktree.prepare(repo, branch)
    t.after(() => { rmSync(prepared.path, { recursive: true, force: true }) })
    const dispatchId = 'disp_real_worker'
    const identities = createCliIdentityRegistry()
    const revoked: string[] = []
    // No `cliPath` and no CLI url on purpose: without the bundled CLI in its prompt the worker reports in its
    // final text instead of calling `bot-rooms progress / worker-done`. The worker_done round trip — the real
    // worker calling the CLI verb back into the host with its dispatch-bound token — is verified in the
    // real-machine acceptance, not here (a call from this test would reach whatever instance the user's
    // own `cli.json` points at).
    const { backend, spawn, logs } = await buildRig(t, '', {
      cliPath: undefined,
      env: () => ({}),
      issueToken: (identity) => identities.issue(identity),
      revokeToken: (token) => { revoked.push(token); identities.revoke(token) },
      limits: { exitGraceMs: 10_000, terminateGraceMs: 5_000, idleDisposeMs: 60_000, promptWaitMs: 100_000 },
    })
    const statuses: Array<{ readonly kind: string; readonly reason?: string }> = []
    const progress: ProgressStep[] = []
    const sink: BackendSink = {
      onStatus: (state) => { statuses.push(state) },
      onApproval: async () => 'unavailable',
      onProgress: async (step) => { progress.push(step) },
    }
    const bot: Bot = { ...botFor(repo), name: 'Marlo' }
    const task = 'Create the file notes/worker.txt containing exactly one line: ok. Then git add and git commit it (message: Add notes/worker.txt). Do not ask any question.'
    const session = await backend.openWorker({ bot, cwd: prepared.path }, { worktreePath: prepared.path, task, dispatchId, sink })
    try {
      assert.equal(spawn.calls.length, 1, 'one child for the worker')
      const spec = spawn.calls[0]!.spec
      assert.equal(spec.cwd, prepared.path, 'the worker runs in the worktree')
      const argv = spec.argv
      assert.ok(argv.includes('--print') && argv.includes('--output-format') && argv.includes('stream-json') && argv.includes('--input-format'), 'the print-mode transport flags')
      assert.ok(argv.every((arg) => !/--mcp-config|--permission-prompt-tool|--permission-mode|--dangerously-skip-permissions|--allowedTools|--resume|--tools/u.test(arg)), 'no CLI url wired → no prompt channel; no permission setting → no permission / tool flag; no resume for a worker')
      const personaAt = argv.indexOf('--append-system-prompt')
      const persona = argv[personaAt + 1] ?? ''
      assert.match(persona, /^You are "Marlo"/u, 'the persona part of the worker prompt is the bot name')
      assert.match(persona, /cannot ask the human any question/u)
      assert.equal(persona.includes(task), false, 'the task is the stdin message, not part of the system prompt')
      assert.equal(spec.env?.[CLI_ENV.dispatchId], dispatchId)
      assert.equal(typeof spec.env?.[CLI_ENV.token], 'string', "the worker's own token rides in the env")
      assert.ok(argv.every((arg) => !arg.includes(spec.env?.[CLI_ENV.token] ?? '§')), 'the token is never in the argv')

      await bounded(async () => {
        while (statuses.length === 0) await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
        return statuses[0]
      }, 'worker run', 180_000)
      const status = statuses[0]!
      t.diagnostic(`worker status: ${JSON.stringify(status)}; progress: ${JSON.stringify(progress.map((step) => mask(step.text)))}`)

      assert.equal(status.kind, 'idle', `the run ended with a result frame (no worker_done here → idle, which host/dispatch turns into F14 unknown): ${JSON.stringify(status)} ${logs.join(' | ')}`)
      assert.ok(progress.length >= 1, `at least one progress step reached the sink: ${JSON.stringify(progress)}`)
      assert.ok(progress.every((step) => step.text.length <= 600 && !/[\u202a-\u202e]/u.test(step.text)), 'progress steps are bounded and carry no bidi controls')
      assert.ok(progress.some((step) => /tool: (Write|Bash)/u.test(step.text)), 'the tool calls of the worker are on the progress')

      const file = join(prepared.path, 'notes', 'worker.txt')
      assert.ok(existsSync(file), 'the worker wrote notes/worker.txt in the worktree')
      assert.equal(readFileSync(file, 'utf8').trim(), 'ok')
      const log = await git(prepared.path, ['log', '--oneline', '-n', '5'])
      assert.equal(log.split('\n').length, 2, `one commit on top of the init commit: ${log}`)
      assert.equal(await git(repo, ['rev-parse', '--short', `${branch}`]), await git(prepared.path, ['rev-parse', '--short', 'HEAD']), 'the branch of the worktree carries the commit')
      assert.equal(await git(prepared.path, ['status', '--porcelain']), '', 'the worktree is clean after the commit')
      assert.ok(logs.some((line) => line.startsWith('backend.result ')), `a result frame ended the run: ${logs.join(' | ')}`)
      assert.ok(!logs.some((line) => line.includes('permission_denials') && /"permission_denials":\[\{/u.test(line)), 'nothing was refused by the CLI')
      await session.cancel('test done')
    } finally {
      await backend.dispose()
      await worktree.remove(prepared.path).catch(() => undefined)
    }
  })
})
