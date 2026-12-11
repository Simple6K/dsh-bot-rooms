/**
 * S2 · the prompt channel of `backends/claude-stream-json` (`docs/ref/evidence/ccb-dev-prompt-channel.md`):
 * every child is started with `--mcp-config <private 0600 json> --permission-prompt-tool
 * mcp__bot_rooms_prompt__bot_rooms_prompt` and one instance of the bundled `prompt-server.mjs`; the
 * server's `tools/call` reaches the host's `prompt` CLI verb with the child's own token, over a real
 * loopback socket here. `AskUserQuestion` → `sink.onQuestion` → the card's picks come back as
 * `{behavior:'allow', updatedInput:{…, answers}}`; any other tool → `sink.onApproval` → allow / deny;
 * nothing is ever allowed without the human. Turn end, cancel, exit and unload settle every pending
 * request with a deny; a repeated `tool_use_id` gets the first reply; the config file goes with the child.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, utimesSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BackendOpenError, type ApprovalOutcome, type ApprovalRequest, type BackendSink, type QuestionOutcome, type QuestionRequest } from '../../host/ports.ts'
import {
  ASK_USER_QUESTION_TOOL, PERMISSION_PROMPT_TOOL, PROMPT_SERVER_PATH,
  approvalSummaryOf, askQuestionsOf, createClaudeStreamJsonBackend, denyReply, promptConfigOf, promptOutcomeReply, userArgsOf,
  type ClaudeStreamJsonBackendOptions, type PromptRequestInfo,
} from '../../host/backends/claude-stream-json/index.ts'
import type { Bot, ItemQuestion, Question } from '../../shared/domain/types.ts'
import { CLI_ENV, PROMPT_ENV, type CliPromptReply } from '../../shared/protocol/cli.ts'
import { askText } from '../../shared/domain/items.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { startPromptHost, type PromptHost } from './helpers/prompt-host.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'
const BACKEND_LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }
const wire = (request: { readonly tool_name: string; readonly tool_use_id: string; readonly input: object }): PromptRequestInfo => ({ toolName: request.tool_name, input: request.input as Record<string, unknown>, toolUseId: request.tool_use_id })
const ASK = {
  tool_name: ASK_USER_QUESTION_TOOL,
  tool_use_id: 'toolu_ask_1',
  input: {
    questions: [
      { question: 'Red or blue?', header: 'Color pick', options: [{ label: 'Red', description: 'The warm option' }, { label: 'Blue', description: 'The cool option' }], multiSelect: false },
      { question: 'Which features?', header: 'Features', options: [{ label: 'Auth' }, { label: 'Billing' }, { label: 'Logs' }], multiSelect: true },
    ],
  },
}
const BASH = { tool_name: 'Bash', tool_use_id: 'toolu_bash_1', input: { command: 'rm -rf /tmp/x', description: 'clean up' } }

/** A sink that records what the backend raised and answers from `nextQuestion` / `nextApproval` (default: never resolves, like an unseen card). */
function makeSink(): BackendSink & {
  readonly questions: QuestionRequest[]
  readonly approvals: ApprovalRequest[]
  nextQuestion: (request: QuestionRequest) => Promise<QuestionOutcome>
  nextApproval: (request: ApprovalRequest) => Promise<ApprovalOutcome>
} {
  const sink = {
    questions: [] as QuestionRequest[],
    approvals: [] as ApprovalRequest[],
    nextQuestion: (_request: QuestionRequest): Promise<QuestionOutcome> => new Promise<QuestionOutcome>(() => undefined),
    nextApproval: (_request: ApprovalRequest): Promise<ApprovalOutcome> => new Promise<ApprovalOutcome>(() => undefined),
    onStatus: (): void => undefined,
    onApproval: (request: ApprovalRequest): Promise<ApprovalOutcome> => { sink.approvals.push(request); return sink.nextApproval(request) },
    onQuestion: (request: QuestionRequest): Promise<QuestionOutcome> => { sink.questions.push(request); return sink.nextQuestion(request) },
    onProgress: async (): Promise<void> => undefined,
  }
  return sink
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
const parsed = (output: { readonly text: string }): { readonly server: string; readonly tools: string[]; readonly mode: string; readonly replies: CliPromptReply[] } => {
  const lines = output.text.split('\n')
  const replies = JSON.parse((lines.find((line) => line.startsWith('PROMPT-REPLIES ')) ?? '[]').slice('PROMPT-REPLIES '.length)) as Array<{ readonly text: string }>
  return {
    server: (lines.find((line) => line.startsWith('PROMPT-SERVER ')) ?? '').slice('PROMPT-SERVER '.length),
    tools: JSON.parse((lines.find((line) => line.startsWith('PROMPT-TOOLS ')) ?? '[]').slice('PROMPT-TOOLS '.length).split(' SCHEMA ')[0] ?? '[]') as string[],
    mode: (lines.find((line) => line.startsWith('PROMPT-MODE ')) ?? '').slice('PROMPT-MODE '.length),
    replies: replies.map((reply) => JSON.parse(reply.text) as CliPromptReply),
  }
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

interface Built {
  readonly backend: ReturnType<typeof createClaudeStreamJsonBackend>
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly host: PromptHost
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly mints: string[]
}

/** The backend over the fake CLI, its tokens minted by the host's identity registry, the `prompt` verb behind a real socket. */
async function build(t: TestContext, extra: Partial<ClaudeStreamJsonBackendOptions> = {}): Promise<Built> {
  const host = await startPromptHost(async (botId, request) => backend.prompt(botId, request as PromptRequestInfo))
  t.after(() => host.close())
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const mints: string[] = []
  const backend = createClaudeStreamJsonBackend({
    spawn, readSoul: async () => SOUL, limits: BACKEND_LIMITS,
    env: () => ({ [CLI_ENV.url]: host.origin }),
    issueToken: (identity) => { const token = host.issueToken(identity.botId); mints.push(token); return token },
    revokeToken: (token) => host.revokeToken(token),
    log: (event, data) => { logs.push({ event, data }) },
    forwardStderr: () => undefined,
    ...extra,
  })
  t.after(() => backend.dispose())
  return { backend, spawn, host, logs, mints }
}

/** The card's questions as the room stores them (`multi` / `recommended` written explicitly), the shape `askText` takes. */
const stored = (questions: readonly Question[]): ItemQuestion[] => questions.map((question) => ({ ...question, multi: question.multi, recommended: question.recommended }))
/** The bytes the card costs its post: the questions as JSON plus the post text — the guard `posts.append` applies. */
const postBytes = (asked: { readonly title: string; readonly questions: readonly Question[] }): number => Buffer.byteLength(JSON.stringify(asked.questions), 'utf8') + Buffer.byteLength(askText(asked.title, stored(asked.questions)), 'utf8')

const mcpConfigPath = (argv: readonly string[]): string | undefined => {
  const at = argv.indexOf('--mcp-config')
  return at === -1 ? undefined : argv[at + 1]
}

describe('claude-stream-json · prompt channel: argv, config file, switch', () => {
  it('adds --mcp-config <private file> --permission-prompt-tool <full tool name>, drops a user pair, and deletes the file with the child', async (t: TestContext) => {
    const { backend, spawn, logs, mints } = await build(t)
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--mcp-config', '/someone-elses.json', '--permission-prompt-tool', 'stdio']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    const configPath = mcpConfigPath(argv)
    assert.ok(configPath !== undefined, 'the child is pointed at a private mcp config')
    assert.ok(configPath.includes('dsh-bot-rooms-prompt-'), 'the file lives in a private temp directory')
    assert.equal(argv[argv.indexOf('--permission-prompt-tool') + 1], PERMISSION_PROMPT_TOOL)
    assert.equal(PERMISSION_PROMPT_TOOL, 'mcp__bot_rooms_prompt__bot_rooms_prompt', 'the flag value is the MCP tool\'s full name (a short one is "not found")')
    assert.equal(argv.includes('/someone-elses.json'), false)
    assert.equal(argv.includes('stdio'), false)
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.ownedFlagDropped').map((entry) => entry.data.flag), ['--mcp-config', '--permission-prompt-tool'])
    assert.equal(existsSync(configPath), false, 'the config file is gone once the child exited')
    assert.equal(existsSync(dirname(configPath)), false, 'and so is its directory')
    assert.equal(JSON.stringify(logs).includes(mints[0] ?? 'no-token'), false, 'the child\'s token never reaches a log line')
    // The pure argv helper: the pair sits after the transport flags; without a config nothing is added and the user's pair is kept.
    assert.deepEqual(userArgsOf(['--mcp-config', 'own.json', '--permission-prompt-tool=stdio', 'keep']), ['--mcp-config', 'own.json', '--permission-prompt-tool=stdio', 'keep'])
  })

  it('the config file is 0600 in a 0700 directory while the child runs, holds the bundled server, the callback and the token', async (t: TestContext) => {
    const { backend } = await build(t)
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', '[]']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const seen = parsed(output)
    assert.equal(seen.mode, 'json 600 DIR 700')
    assert.equal(seen.server, 'dsh-bot-rooms-prompt 2025-06-18', 'the server answers initialize with the requested protocol version')
    assert.deepEqual(seen.tools, ['bot_rooms_prompt'], 'tools/list offers exactly one tool')
    assert.match(output.text, /SCHEMA \["tool_name","input"\]/u)
    const config = promptConfigOf({ serverPath: '/srv/prompt-server.mjs', nodePath: '/bin/node', url: 'http://127.0.0.1:3099', token: 'TOKEN-SENTINEL', timeoutMs: 5 })
    assert.deepEqual(config, {
      mcpServers: { bot_rooms_prompt: { type: 'stdio', command: '/bin/node', args: ['/srv/prompt-server.mjs'], env: { [PROMPT_ENV.url]: 'http://127.0.0.1:3099/dsh-bot-rooms/cli/prompt', [PROMPT_ENV.token]: 'TOKEN-SENTINEL', [PROMPT_ENV.timeoutMs]: '5' } } },
    })
    assert.ok(PROMPT_SERVER_PATH.endsWith('prompt-server.mjs'))
  })

  it('without a token, without the CLI url, or with the channel off: no flags, a reason is logged, and prompt() denies', async (t: TestContext) => {
    const spawn = createNodeSpawn()
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const backend = createClaudeStreamJsonBackend({ spawn, readSoul: async () => SOUL, limits: BACKEND_LIMITS, log: (event, data) => { logs.push({ event, data }) } })
    t.after(() => backend.dispose())
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--mcp-config', 'own.json']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.equal(argv.some((arg) => arg.includes('dsh-bot-rooms-prompt-')), false, 'no config of ours is written')
    assert.equal(argv[argv.indexOf('--mcp-config') + 1], 'own.json', 'a user\'s own pair is kept when the channel is off')
    assert.equal(argv.includes('--permission-prompt-tool'), false, 'no prompt tool of ours is named')
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.promptChannelOff').map((entry) => entry.data.reason), ['no token'])
    assert.deepEqual(await backend.prompt('bot-1', { toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' }), denyReply('no ccb-dev turn of this bot is running'), 'no live turn → denied, never a default allow')
    const off = await build(t, { promptChannel: false })
    const offSession = await off.backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await offSession.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(mcpConfigPath(off.spawn.calls[0]?.spec.argv ?? []), undefined)
    assert.deepEqual(off.logs.filter((entry) => entry.event === 'backend.promptChannelOff').map((entry) => entry.data.reason), ['disabled'])
  })

  it('a bot of another kind still fails to open', async (t: TestContext) => {
    const { backend } = await build(t)
    await assert.rejects(backend.open({ bot: botFor([], { agent: { kind: 'cli-acp', command: 'x', args: [] } }), cwd: '/tmp' }, makeSink()), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config')
  })
})

describe('claude-stream-json · prompt channel: requests over the real socket', () => {
  it('AskUserQuestion → sink.onQuestion with structured questions → the picks come back as {behavior:allow, updatedInput:{…, answers}}; multi-select joins with ", "', async (t: TestContext) => {
    const { backend, host } = await build(t)
    const sink = makeSink()
    sink.nextQuestion = async () => ({ kind: 'answered', choices: [['Red'], ['Billing', 'Auth']] })
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([ASK])]), cwd: '/tmp' }, sink)
    const output = await session.deliver(turn('op-7', 'x'), new AbortController().signal)
    assert.equal(sink.questions.length, 1)
    const raised = sink.questions[0]!
    assert.equal(raised.callId, 'toolu_ask_1')
    assert.equal(raised.toolName, ASK_USER_QUESTION_TOOL)
    assert.equal(raised.turnOpId, 'op-7', 'the card attaches to the running turn')
    assert.equal(raised.title, 'Color pick / Features', 'the headers name the card')
    assert.deepEqual(raised.questions, [
      { prompt: 'Red or blue?', options: ['Red', 'Blue'], descriptions: ['The warm option', 'The cool option'], header: 'Color pick' },
      { prompt: 'Which features?', options: ['Auth', 'Billing', 'Logs'], multi: true, header: 'Features' },
    ])
    const { replies } = parsed(output)
    assert.equal(replies.length, 1)
    assert.deepEqual(replies[0], {
      behavior: 'allow',
      updatedInput: { ...ASK.input, answers: { 'Red or blue?': 'Red', 'Which features?': 'Billing, Auth' } },
    })
    assert.equal(host.seen.length, 1)
    assert.equal(host.seen[0]?.botId, 'bot-1', 'the child\'s token resolved to its bot')
    assert.deepEqual((host.seen[0]?.body as { toolName: string; toolUseId: string }).toolUseId, 'toolu_ask_1')
  })

  it('a dismissed / denied question → {behavior:deny, message}', async (t: TestContext) => {
    const { backend } = await build(t)
    const sink = makeSink()
    sink.nextQuestion = async () => ({ kind: 'denied', message: 'the human dismissed the question' })
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([ASK])]), cwd: '/tmp' }, sink)
    const { replies } = parsed(await session.deliver(turn('op-1', 'x'), new AbortController().signal))
    assert.deepEqual(replies, [denyReply('the human dismissed the question')])
  })

  it('a malformed AskUserQuestion is denied without reaching the sink', async (t: TestContext) => {
    const { backend } = await build(t)
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([{ ...ASK, input: { questions: [{ question: 'q', options: [] }] } }])]), cwd: '/tmp' }, sink)
    const { replies } = parsed(await session.deliver(turn('op-1', 'x'), new AbortController().signal))
    assert.equal(sink.questions.length, 0)
    assert.deepEqual(replies, [denyReply('the AskUserQuestion request has no showable questions')])
  })

  it('any other tool → sink.onApproval with the tool name and a summary; allow → updatedInput is the input; reject / cancel / unavailable → deny', async (t: TestContext) => {
    const { backend } = await build(t)
    const sink = makeSink()
    const outcomes: ApprovalOutcome[] = ['allowed-once', 'rejected', 'cancelled', 'unavailable']
    sink.nextApproval = async () => outcomes.shift() ?? 'rejected'
    const requests = [BASH, { ...BASH, tool_use_id: 'b2' }, { ...BASH, tool_use_id: 'b3' }, { ...BASH, tool_use_id: 'b4' }]
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify(requests)]), cwd: '/tmp' }, sink)
    const { replies } = parsed(await session.deliver(turn('op-3', 'x'), new AbortController().signal))
    assert.deepEqual(sink.approvals.map((entry) => [entry.callId, entry.toolName, entry.turnOpId]), [['toolu_bash_1', 'Bash', 'op-3'], ['b2', 'Bash', 'op-3'], ['b3', 'Bash', 'op-3'], ['b4', 'Bash', 'op-3']])
    assert.equal(sink.approvals[0]?.reason, 'command: rm -rf /tmp/x\ndescription: clean up', 'the card shows the fields a human recognises')
    assert.deepEqual(replies[0], { behavior: 'allow', updatedInput: BASH.input }, 'allow returns the request\'s input unchanged')
    assert.deepEqual(replies.slice(1), [denyReply('the human rejected the request'), denyReply('the turn ended before the request was decided'), denyReply('no live turn could decide the request')])
  })

  it('S6 · a tool the human ticked 「总是允许此工具」 for is allowed without a card (the same allowlist cli-acp reads); anything else is still a card', async (t: TestContext) => {
    const { backend, logs, host } = await build(t, { isAllowed: (botId, toolName) => botId === 'bot-1' && toolName === 'Write' })
    const sink = makeSink()
    sink.nextApproval = async () => 'rejected'
    const WRITE = { tool_name: 'Write', tool_use_id: 'w1', input: { file_path: '/tmp/allow.txt', content: 'hello' } }
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([WRITE, BASH])]), cwd: '/tmp' }, sink)
    const { replies } = parsed(await session.deliver(turn('op-1', 'x'), new AbortController().signal))
    assert.deepEqual(replies, [{ behavior: 'allow', updatedInput: WRITE.input }, denyReply('the human rejected the request')])
    assert.deepEqual(sink.approvals.map((entry) => entry.toolName), ['Bash'], 'only the tool outside the allowlist became a card')
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.promptAllowedByAllowlist').map((entry) => entry.data.toolName), ['Write'])
    assert.equal(host.seen.length, 2, 'both requests still arrive through the child\'s own token')
    // No allowlist wired → every request is a card (the fail-closed default).
    const plain = await build(t)
    const plainSink = makeSink()
    plainSink.nextApproval = async () => 'rejected'
    const plainSession = await plain.backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([WRITE])]), cwd: '/tmp' }, plainSink)
    await plainSession.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(plainSink.approvals.length, 1)
  })

  it('S6 · the token is replaced in every text of a question card; the reply keys still match the CLI\'s own questions', async (t: TestContext) => {
    const host = await startPromptHost(async (botId, request) => backend.prompt(botId, request as PromptRequestInfo))
    t.after(() => host.close())
    // The token is minted before the child exists, so the fake can be told to echo it into the question.
    const token = host.issueToken('bot-1')
    const spawn = createNodeSpawn()
    const backend = createClaudeStreamJsonBackend({
      spawn, readSoul: async () => SOUL, limits: BACKEND_LIMITS,
      env: () => ({ [CLI_ENV.url]: host.origin }),
      issueToken: () => token, revokeToken: host.revokeToken, forwardStderr: () => undefined,
    })
    t.after(() => backend.dispose())
    const leaky = { tool_name: ASK_USER_QUESTION_TOOL, tool_use_id: 'toolu_leak', input: { questions: [{ question: `Is ${token} right?`, header: `H ${token}`, options: [{ label: `A ${token}`, description: `d ${token}` }, { label: 'Plain' }] }] } }
    const sink = makeSink()
    sink.nextQuestion = async () => ({ kind: 'answered', choices: [['Plain']] })
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([leaky])]), cwd: '/tmp' }, sink)
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const raised = sink.questions[0]
    assert.ok(raised !== undefined)
    assert.equal(raised.title, 'H [token]')
    assert.equal(JSON.stringify(raised).includes(token), false, 'no field of the card carries the token')
    assert.deepEqual(raised.questions, [{ prompt: 'Is [token] right?', options: ['A [token]', 'Plain'], descriptions: ['d [token]', ''], header: 'H [token]' }])
    // The CLI compares `answers` keys with its own question text: the key is the unredacted (cut) prompt, so the card's
    // redacted label is not an option any more (fail closed) while a plain one is answered under the CLI's own key.
    assert.deepEqual(promptOutcomeReply({ toolName: ASK_USER_QUESTION_TOOL, input: leaky.input, toolUseId: 'toolu_leak' }, { kind: 'answered', choices: [['Plain'], ['A [token]']] }), {
      behavior: 'allow', updatedInput: { ...leaky.input, answers: { [`Is ${token} right?`]: 'Plain' } },
    }, 'a redacted label matches no option of the CLI and is dropped; a plain one is answered under the CLI\'s own key')
  })

  it('S6 · a question card is held to askCardMaxBytes the way a post is measured: descriptions go first, then the texts are cut', () => {
    const big = (char: string): string => char.repeat(LIMITS.itemTextMax)
    const input = { questions: Array.from({ length: LIMITS.askQuestionsMax }, (_, index) => ({ question: `${String(index)} ${big('题')}`, header: 'h', options: Array.from({ length: LIMITS.askOptionsMax }, (_, at) => ({ label: `o${String(at)} ${big('选')}`, description: big('述') })) })) }
    // Default budget: whatever the agent sends, the card's JSON + its post text stay well under postBytesMax.
    const full = askQuestionsOf(input)
    assert.ok(full !== undefined)
    const bytes = postBytes(full)
    assert.ok(bytes <= LIMITS.postBytesMax - 16 * 1024, `${String(bytes)} bytes of a 64 KiB post`)
    assert.ok(full.questions[0]?.descriptions === undefined, 'the descriptions were the bulk and went first')
    assert.ok(full.questions.every((question) => question.prompt.length < LIMITS.itemTextMax), 'and the prompts were still cut')
    const bare = askQuestionsOf(input, 2_048)
    assert.ok(bare !== undefined)
    assert.ok(postBytes(bare) <= 2_048, `${String(postBytes(bare))} bytes`)
    // A card under the budget is untouched (descriptions kept).
    assert.deepEqual(askQuestionsOf(ASK.input, 2_048), askQuestionsOf(ASK.input))
    // Invisible characters never reach a question a human reads.
    assert.equal(askQuestionsOf({ questions: [{ question: 'ok \u202Erm', header: 'h\u200b', options: [{ label: 'a\u2066b', description: 'd\ufeff' }] }] })?.questions[0]?.prompt, 'ok rm')
  })

  it('S6 · a prompt config directory left by a killed host (over a day old, this uid) is swept on the first channel; fresh ones and other names stay', async (t: TestContext) => {
    const own = mkdtempSync(join(tmpdir(), 'br-prompt-sweep-root-'))
    const previousTmpdir = process.env.TMPDIR
    process.env.TMPDIR = own
    t.after(() => {
      if (previousTmpdir === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previousTmpdir
      rmSync(own, { recursive: true, force: true })
    })
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000)
    const stale = join(own, 'dsh-bot-rooms-prompt-stale')
    mkdirSync(stale); mkdirSync(join(stale, 'inner'))
    utimesSync(stale, twoDaysAgo, twoDaysAgo)
    const fresh = join(own, 'dsh-bot-rooms-prompt-fresh')
    mkdirSync(fresh)
    const other = join(own, 'someone-elses-dir')
    mkdirSync(other); utimesSync(other, twoDaysAgo, twoDaysAgo)
    const { backend, logs } = await build(t)
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(existsSync(stale), false, 'the stale prompt directory of a killed host is removed')
    assert.equal(existsSync(fresh), true, 'a fresh one may belong to a live host')
    assert.equal(existsSync(other), true, 'only our prefix is looked at')
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.promptStaleRemoved').map((entry) => entry.data.path), [stale])
    assert.deepEqual(readdirSync(own).filter((name) => name.startsWith('dsh-bot-rooms-prompt-')), ['dsh-bot-rooms-prompt-fresh'], 'this turn\'s own directory went with its child')
  })

  it('the approval summary is cut and strips control characters', async (t: TestContext) => {
    const { backend } = await build(t, { limits: { ...BACKEND_LIMITS, promptSummaryMaxChars: 40 } })
    const sink = makeSink()
    sink.nextApproval = async () => 'rejected'
    const session = await backend.open({ bot: botFor(['--mode', 'prompt', '--prompt-requests', JSON.stringify([{ ...BASH, input: { command: `echo \u0007 ${'x'.repeat(200)}` } }])]), cwd: '/tmp' }, sink)
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const reason = sink.approvals[0]?.reason ?? ''
    assert.equal(reason.includes('\u0007'), false)
    assert.ok(reason.length <= 40 && reason.endsWith('…'), reason)
    assert.deepEqual(promptOutcomeReply({ toolName: 'Edit', input: { file_path: '/a.ts' }, toolUseId: undefined }, 'rejected'), denyReply('the human rejected the request'))
    assert.equal(approvalSummaryOf('Edit', { file_path: '/a <b>.ts' }, 600), 'file_path: /a <b>.ts', 'the summary is text; the client escapes it')
    assert.ok(approvalSummaryOf('Bash', {}, 600).startsWith('Bash {}'))
  })

  it('a repeated tool_use_id is answered once: one raise, the same reply for the duplicate', async (t: TestContext) => {
    const { backend } = await build(t)
    const sink = makeSink()
    const card = Promise.withResolvers<QuestionOutcome>()
    sink.nextQuestion = () => card.promise
    const session = await backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([ASK])]), cwd: '/tmp' }, sink)
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => sink.questions.length, (count) => count === 1, 'the question to reach the sink')
    // The duplicate arrives while the first card is still open: it gets the first reply, never a second card.
    const first = backend.prompt('bot-1', wire(ASK))
    const second = backend.prompt('bot-1', wire(ASK))
    card.resolve({ kind: 'answered', choices: [['Blue'], ['Logs']] })
    const outcome = await Promise.all([first, second])
    assert.equal(sink.questions.length, 1)
    assert.deepEqual(outcome[0], outcome[1])
    assert.deepEqual(outcome[0], { behavior: 'allow', updatedInput: { ...ASK.input, answers: { 'Red or blue?': 'Blue', 'Which features?': 'Logs' } } })
    await session.cancel('done')
    await running.catch(() => undefined)
  })

  it('cancelling the turn while a request is pending settles it with a deny, terminates the child and removes the config file', async (t: TestContext) => {
    const { backend, spawn } = await build(t)
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([BASH])]), cwd: '/tmp' }, sink)
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => sink.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const configPath = mcpConfigPath(spawn.calls[0]?.spec.argv ?? [])
    assert.ok(configPath !== undefined && existsSync(configPath), 'the config exists while the child runs')
    const pending = backend.prompt('bot-1', wire({ ...BASH, tool_use_id: 'late' }))
    await session.cancel('stopped by the human')
    assert.deepEqual(await pending, denyReply('the turn ended before the room decided'), 'the sink never answered; the backend still settles the request')
    await assert.rejects(running, (error: unknown) => error instanceof Error && error.name === 'TurnCancelled')
    assert.ok((spawn.calls[0]?.terminates ?? 0) >= 1)
    assert.equal(existsSync(configPath), false, 'the config file is removed with the cancelled turn')
  })

  it('the wait is bounded: no decision within promptWaitMs → deny', async (t: TestContext) => {
    const { backend, logs } = await build(t, { limits: { ...BACKEND_LIMITS, promptWaitMs: 80 } })
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([BASH])]), cwd: '/tmp' }, sink)
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => sink.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const started = Date.now()
    assert.deepEqual(await backend.prompt('bot-1', wire({ ...BASH, tool_use_id: 'slow' })), denyReply('the room did not decide in time'))
    assert.ok(Date.now() - started < 2_000)
    assert.ok(logs.some((entry) => entry.event === 'backend.promptTimedOut'))
    await session.cancel('done')
    await running.catch(() => undefined)
  })

  it('the per-turn bound denies every request past maxPromptsPerTurn, and a sink without onQuestion cannot take questions', async (t: TestContext) => {
    const { backend } = await build(t, { limits: { ...BACKEND_LIMITS, maxPromptsPerTurn: 2 } })
    const sink = makeSink()
    sink.nextApproval = async () => 'rejected'
    const session = await backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([{ ...BASH, tool_use_id: 'a' }, { ...BASH, tool_use_id: 'b' }])]), cwd: '/tmp' }, sink)
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => sink.approvals.length, (count) => count === 2, 'both approvals to reach the sink')
    assert.deepEqual(await backend.prompt('bot-1', wire({ ...BASH, tool_use_id: 'c' })), denyReply('more than 2 permission requests in one turn'))
    await session.cancel('done')
    await running.catch(() => undefined)
    // A sink without onQuestion (older sinks, worker sinks) → the ask is denied, not dropped.
    const bareSpawn = createNodeSpawn()
    const bare = createClaudeStreamJsonBackend({ spawn: bareSpawn, readSoul: async () => SOUL, limits: BACKEND_LIMITS })
    t.after(() => bare.dispose())
    const bareSink: BackendSink = { onStatus: () => undefined, onApproval: () => new Promise<ApprovalOutcome>(() => undefined), onProgress: async () => undefined }
    const bareSession = await bare.open({ bot: botFor(['--mode', 'hang']), cwd: '/tmp' }, bareSink)
    const bareRunning = bareSession.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => bareSpawn.calls.length, (count) => count >= 1, 'the child')
    assert.deepEqual(await bare.prompt('bot-1', wire(ASK)), denyReply('this room cannot take questions from the agent'))
    await bareSession.cancel('done')
    await bareRunning.catch(() => undefined)
  })

  it('dispose() during a pending request settles it with a deny', async (t: TestContext) => {
    const { backend } = await build(t)
    const sink = makeSink()
    const session = await backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([BASH])]), cwd: '/tmp' }, sink)
    const running = session.deliver(turn('op-1', 'x'), new AbortController().signal)
    await until(() => sink.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const pending = backend.prompt('bot-1', wire({ ...BASH, tool_use_id: 'x' }))
    await backend.dispose()
    assert.deepEqual(await pending, denyReply('the turn ended before the room decided'))
    await assert.rejects(running, (error: unknown) => error instanceof Error && error.name === 'TurnCancelled')
  })
})

describe('claude-stream-json · prompt channel: pure mapping', () => {
  it('AskUserQuestion input → questions (cut, defaults left out), and the outcome → the CLI\'s answers record', () => {
    const asked = askQuestionsOf(ASK.input)
    assert.deepEqual(asked, {
      title: 'Color pick / Features',
      questions: [
        { prompt: 'Red or blue?', options: ['Red', 'Blue'], descriptions: ['The warm option', 'The cool option'], header: 'Color pick' },
        { prompt: 'Which features?', options: ['Auth', 'Billing', 'Logs'], multi: true, header: 'Features' },
      ],
    })
    assert.equal(askQuestionsOf({ questions: [] }), undefined)
    assert.equal(askQuestionsOf({ questions: [{ question: 'q', options: [{ label: '' }, { label: 'b' }] }] }), undefined)
    assert.equal(askQuestionsOf({ questions: [{ question: 'q', options: Array.from({ length: LIMITS.askOptionsMax + 1 }, (_, index) => ({ label: `o${String(index)}` })) }] }), undefined)
    assert.equal(askQuestionsOf(undefined), undefined)
    const long = askQuestionsOf({ questions: [{ question: 'q'.repeat(LIMITS.itemTextMax + 10), options: [{ label: 'l'.repeat(LIMITS.itemTitleMax + 10) }] }] })
    assert.equal(long?.questions[0]?.prompt.length, LIMITS.itemTextMax)
    assert.ok(long?.questions[0]?.prompt.endsWith('…'))
    assert.equal(long?.title, ASK_USER_QUESTION_TOOL, 'no header → the tool name titles the card')

    const request: PromptRequestInfo = wire(ASK)
    assert.deepEqual(promptOutcomeReply(request, { kind: 'answered', choices: [['Red'], ['Not an option']] }), {
      behavior: 'allow', updatedInput: { ...ASK.input, answers: { 'Red or blue?': 'Red', 'Which features?': '' } },
    }, 'a label that is not one of the options is dropped, never echoed back')
    assert.deepEqual(promptOutcomeReply(request, { kind: 'denied', message: 'no' }), denyReply('no'))
    assert.deepEqual(promptOutcomeReply({ ...request, toolName: 'Bash', input: { command: 'ls' } }, 'allowed-once'), { behavior: 'allow', updatedInput: { command: 'ls' } })
  })
})
