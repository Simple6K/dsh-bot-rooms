/**
 * B · a worker's permission requests reach the room (`DECISIONS.md` B; product rule「worker 的权限请求进房间」): the
 * worker child carries the prompt channel too, and a request arriving with the worker's token (`dispatchId`) is routed to
 * the worker's running child — `AskUserQuestion` is denied outright (a worker cannot ask), any other tool is an approval
 * card on the dispatch (`sink.onApproval` with `dispatchId`, `turnOpId` empty) unless the bot's allowlist already allows
 * it; allow → `{behavior:'allow', updatedInput}`, reject / unavailable → deny; run end, cancel, timeout and unload deny
 * every pending request; a repeated `tool_use_id` gets the first reply; the per-run bound holds; a turn of the same bot
 * is never mixed up with its worker.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ApprovalOutcome, ApprovalRequest, BackendSink, ProgressStep } from '../../host/ports.ts'
import { createClaudeStreamJsonBackend, denyReply, type ClaudeStreamJsonBackendOptions, type PromptRequestInfo } from '../../host/backends/claude-stream-json/index.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_ENV, type CliPromptReply } from '../../shared/protocol/cli.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { startPromptHost, type PromptHost } from './helpers/prompt-host.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }
const wire = (request: { readonly tool_name: string; readonly tool_use_id: string; readonly input: object }): PromptRequestInfo => ({ toolName: request.tool_name, input: request.input as Record<string, unknown>, toolUseId: request.tool_use_id })
const ASK = { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_ask_w', input: { questions: [{ question: 'Red or blue?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] } }
const BASH = { tool_name: 'Bash', tool_use_id: 'toolu_bash_w', input: { command: 'rm -rf /tmp/x', description: 'clean up' } }
const WRITE = { tool_name: 'Write', tool_use_id: 'toolu_write_w', input: { file_path: '/wt/notes.txt', content: 'hi' } }

/** A worker sink that records what the backend raised and answers from `nextApproval` (default: like an unseen card — waits until `settle`). */
function makeSink(): BackendSink & {
  readonly approvals: ApprovalRequest[]
  readonly questions: unknown[]
  readonly progress: ProgressStep[]
  readonly statuses: string[]
  nextApproval: (request: ApprovalRequest) => Promise<ApprovalOutcome>
  /** Answers every card still waiting on the default `nextApproval`. */
  settle: (outcome: ApprovalOutcome) => void
} {
  const waiters: Array<(outcome: ApprovalOutcome) => void> = []
  const sink = {
    approvals: [] as ApprovalRequest[],
    questions: [] as unknown[],
    progress: [] as ProgressStep[],
    statuses: [] as string[],
    nextApproval: (_request: ApprovalRequest): Promise<ApprovalOutcome> => new Promise<ApprovalOutcome>((resolve) => { waiters.push(resolve) }),
    settle: (outcome: ApprovalOutcome): void => { for (const wait of waiters.splice(0)) wait(outcome) },
    onStatus: (state: { readonly kind: string }): void => { sink.statuses.push(state.kind) },
    onApproval: (request: ApprovalRequest): Promise<ApprovalOutcome> => { sink.approvals.push(request); return sink.nextApproval(request) },
    onQuestion: (request: unknown): Promise<never> => { sink.questions.push(request); return new Promise<never>(() => undefined) },
    onProgress: async (step: ProgressStep): Promise<void> => { sink.progress.push(step) },
  }
  return sink
}

function botFor(args: readonly string[]): Bot {
  return {
    id: 'bot-1', name: 'Ada', avatarColor: '#101010', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
    agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, ...args] },
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
/** The replies the fake's prompt MCP client got, as the file it wrote them to (a worker's narration is cut on the card). */
const repliesOf = (path: string): CliPromptReply[] => JSON.parse(readFileSync(path, 'utf8')) as CliPromptReply[]
/** A worker token names its dispatch; the request itself carries nothing — the host adds `dispatchId` from the identity. */
const wireW = (request: { readonly tool_name: string; readonly tool_use_id: string; readonly input: object }, dispatchId: string): PromptRequestInfo => ({ ...wire(request), dispatchId })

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
}

/** The backend over the fake CLI, its tokens minted for the bot *and* the dispatch (the way `host/index.ts` does), the `prompt` verb behind a real socket. */
async function build(t: TestContext, extra: Partial<ClaudeStreamJsonBackendOptions> = {}): Promise<Built> {
  const host = await startPromptHost(async (botId, request) => backend.prompt(botId, request as PromptRequestInfo))
  t.after(() => host.close())
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const backend = createClaudeStreamJsonBackend({
    spawn, readSoul: async () => SOUL, limits: LIMITS,
    env: () => ({ [CLI_ENV.url]: host.origin }),
    issueToken: (identity) => host.issueToken(identity.botId, identity.dispatchId),
    revokeToken: (token) => host.revokeToken(token),
    log: (event, data) => { logs.push({ event, data }) },
    forwardStderr: () => undefined,
    ...extra,
  })
  t.after(() => backend.dispose())
  return { backend, spawn, host, logs }
}

/** Opens a worker over the fake; the parsed prompt replies land in `<worktree>/replies-<dispatchId>.json`. */
async function openWorker(built: Built, mode: string, requests: readonly unknown[], sink: BackendSink, worktree: string, dispatchId = 'disp_w') {
  const repliesPath = join(worktree, `replies-${dispatchId}.json`)
  return built.backend.openWorker({ bot: botFor(['--mode', mode, '--prompt-requests', JSON.stringify(requests), '--replies-record', repliesPath]), cwd: '/tmp/elsewhere' }, { worktreePath: worktree, task: 'make the tests green', dispatchId, sink })
}
const repliesPathOf = (worktree: string, dispatchId = 'disp_w'): string => join(worktree, `replies-${dispatchId}.json`)

describe('claude-stream-json · B worker prompt channel', () => {
  it('the worker child carries the prompt channel (--mcp-config + --permission-prompt-tool) and the config goes with the run', async (t: TestContext) => {
    const built = await build(t)
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = makeSink()
    const session = await openWorker(built, 'w-prompt', [], sink, worktree)
    const argv = built.spawn.calls[0]?.spec.argv ?? []
    const configPath = argv[argv.indexOf('--mcp-config') + 1]
    assert.ok(configPath !== undefined && configPath.includes('dsh-bot-rooms-prompt-'), 'the worker is pointed at a private mcp config')
    assert.equal(argv[argv.indexOf('--permission-prompt-tool') + 1], 'mcp__bot_rooms_prompt__bot_rooms_prompt')
    assert.equal(argv.includes('--resume'), false)
    await until(() => sink.statuses, (all) => all.length === 1, 'the run to end')
    assert.equal(existsSync(configPath), false, 'the config file (with the worker\'s token) is removed when the run ended')
    assert.equal(existsSync(dirname(configPath)), false)
    await session.cancel('done')
    // Without a token (no `issueToken`) the channel is off for a worker too, and a user's own pair is dropped all the same.
    const bare = await build(t, { issueToken: undefined, revokeToken: undefined })
    const bareSink = makeSink()
    await bare.backend.openWorker({ bot: botFor(['--mode', 'w-tools', '--mcp-config', 'own.json', '--permission-prompt-tool', 'stdio']), cwd: undefined }, { worktreePath: worktree, task: 't', dispatchId: 'disp_bare', sink: bareSink })
    const bareArgv = bare.spawn.calls[0]?.spec.argv ?? []
    assert.equal(bareArgv.includes('--mcp-config'), false)
    assert.equal(bareArgv.includes('own.json'), false, 'a user\'s own --mcp-config is never handed to a worker')
    assert.deepEqual(bare.logs.filter((entry) => entry.event === 'backend.promptChannelOff').map((entry) => entry.data), [{ botId: 'bot-1', kind: 'ccb-dev', dispatchId: 'disp_bare', reason: 'no token' }])
  })

  it('AskUserQuestion from a worker is denied without reaching the sink; a permission request becomes an approval on the dispatch; allow → allow, reject → deny', async (t: TestContext) => {
    const built = await build(t)
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = makeSink()
    sink.nextApproval = async () => 'allowed-once'
    const session = await openWorker(built, 'w-prompt', [ASK, BASH], sink, worktree)
    await until(() => sink.statuses, (all) => all.length === 1, 'the run to end')
    const replies = repliesOf(repliesPathOf(worktree))
    assert.equal(replies.length, 2)
    assert.deepEqual(replies[0], denyReply('a worker cannot ask the human; report the open decision in your final reply and continue another way'))
    assert.deepEqual(replies[1], { behavior: 'allow', updatedInput: BASH.input })
    assert.equal(sink.questions.length, 0, 'a worker\'s question never becomes a question card')
    assert.deepEqual(sink.approvals.map((entry) => [entry.callId, entry.toolName, entry.turnOpId, entry.dispatchId, entry.reason]), [[
      'toolu_bash_w', 'Bash', '', 'disp_w', 'command: rm -rf /tmp/x\ndescription: clean up',
    ]], 'the card is attached to the dispatch, not to a turn')
    assert.equal(built.host.seen.length, 2, 'both requests still arrive through the worker\'s own token')
    assert.ok(built.host.seen.every((entry) => entry.botId === 'bot-1'))
    assert.ok(built.logs.some((entry) => entry.event === 'backend.prompt' && entry.data.dispatchId === 'disp_w' && entry.data.question === false))
    assert.ok(built.logs.some((entry) => entry.event === 'backend.promptDenied' && entry.data.dispatchId === 'disp_w'))
    await session.cancel('done')

    // Rejected / unavailable → deny with the room's reason.
    const rejected = makeSink()
    rejected.nextApproval = async () => 'rejected'
    await openWorker(built, 'w-prompt', [BASH], rejected, worktree, 'disp_r')
    await until(() => rejected.statuses, (all) => all.length === 1, 'the run to end')
    assert.deepEqual(repliesOf(repliesPathOf(worktree, 'disp_r')), [denyReply('the human rejected the request')])
    const gone = makeSink()
    gone.nextApproval = async () => 'unavailable'
    await openWorker(built, 'w-prompt', [BASH], gone, worktree, 'disp_u')
    await until(() => gone.statuses, (all) => all.length === 1, 'the run to end')
    assert.deepEqual(repliesOf(repliesPathOf(worktree, 'disp_u')), [denyReply('no live turn could decide the request')])
  })

  it('a tool in the bot\'s allowlist is allowed without a card — the same allowlist a turn card wrote', async (t: TestContext) => {
    const built = await build(t, { isAllowed: (botId, toolName) => botId === 'bot-1' && toolName === 'Write' })
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = makeSink()
    sink.nextApproval = async () => 'rejected'
    await openWorker(built, 'w-prompt', [WRITE, BASH], sink, worktree)
    await until(() => sink.statuses, (all) => all.length === 1, 'the run to end')
    assert.deepEqual(repliesOf(repliesPathOf(worktree)), [{ behavior: 'allow', updatedInput: WRITE.input }, denyReply('the human rejected the request')])
    assert.deepEqual(sink.approvals.map((entry) => entry.toolName), ['Bash'], 'only the tool outside the allowlist became a card')
    assert.deepEqual(built.logs.filter((entry) => entry.event === 'backend.promptAllowedByAllowlist').map((entry) => entry.data.dispatchId), ['disp_w'])
  })

  it('a repeated tool_use_id is one card; the per-run bound denies the rest; an unknown dispatch is denied', async (t: TestContext) => {
    const built = await build(t, { limits: { ...LIMITS, maxPromptsPerTurn: 2 } })
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = makeSink()
    const session = await openWorker(built, 'w-prompt:hang', [BASH], sink, worktree)
    await until(() => sink.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const first = built.backend.prompt('bot-1', wireW({ ...BASH, tool_use_id: 'late' }, 'disp_w'))
    const again = built.backend.prompt('bot-1', wireW({ ...BASH, tool_use_id: 'late' }, 'disp_w'))
    assert.deepEqual(await built.backend.prompt('bot-1', wireW({ ...BASH, tool_use_id: 'c' }, 'disp_w')), denyReply('more than 2 permission requests in one worker run'))
    // The human allows both standing cards; the duplicate and the original share one reply.
    sink.settle('allowed-once')
    assert.deepEqual(await built.backend.prompt('bot-1', wireW(BASH, 'disp_w')), { behavior: 'allow', updatedInput: BASH.input }, 'the standing request gets the first reply')
    assert.deepEqual([await first, await again], [{ behavior: 'allow', updatedInput: BASH.input }, { behavior: 'allow', updatedInput: BASH.input }])
    assert.equal(sink.approvals.length, 2, 'one card per tool call')
    assert.deepEqual(await built.backend.prompt('bot-1', wireW(BASH, 'disp_nope')), denyReply('no worker of this bot is running for this dispatch'))
    await session.cancel('done')
  })

  it('cancelling the worker while a request is pending settles it with a deny; dispose() denies too', async (t: TestContext) => {
    const built = await build(t)
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    // Cancel.
    const sink = makeSink()
    const session = await openWorker(built, 'w-prompt:hang', [BASH], sink, worktree, 'disp_c')
    await until(() => sink.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const pending = built.backend.prompt('bot-1', { ...wire({ ...BASH, tool_use_id: 'x' }), dispatchId: 'disp_c' })
    await session.cancel('stopped by the human')
    assert.deepEqual(await pending, denyReply('the worker run ended before the room decided'))
    // Dispose.
    const last = makeSink()
    await openWorker(built, 'w-prompt:hang', [BASH], last, worktree, 'disp_d')
    await until(() => last.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const late = built.backend.prompt('bot-1', { ...wire({ ...BASH, tool_use_id: 'z' }), dispatchId: 'disp_d' })
    await built.backend.dispose()
    assert.deepEqual(await late, denyReply('the worker run ended before the room decided'))
  })

  it('the wait is bounded: no decision within promptWaitMs → deny', async (t: TestContext) => {
    const built = await build(t, { limits: { ...LIMITS, promptWaitMs: 80 } })
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const slow = makeSink()
    const slowSession = await openWorker(built, 'w-prompt:hang', [BASH], slow, worktree, 'disp_t')
    await until(() => slow.approvals.length, (count) => count === 1, 'the approval to reach the sink')
    const started = Date.now()
    assert.deepEqual(await built.backend.prompt('bot-1', { ...wire({ ...BASH, tool_use_id: 'slow' }), dispatchId: 'disp_t' }), denyReply('the room did not decide in time'))
    assert.ok(Date.now() - started < 2_000)
    assert.ok(built.logs.some((entry) => entry.event === 'backend.promptTimedOut' && entry.data.dispatchId === 'disp_t'))
    await slowSession.cancel('done')
  })

  it('a turn and a worker of the same bot keep their requests apart: the token\'s dispatchId decides whose child answers', async (t: TestContext) => {
    const built = await build(t)
    const worktree = mkdtempSync(join(tmpdir(), 'br-worker-prompt-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const sink = makeSink()
    sink.nextApproval = async () => 'allowed-once'
    const session = await built.backend.open({ bot: botFor(['--mode', 'prompt:hang', '--prompt-requests', JSON.stringify([BASH])]), cwd: '/tmp' }, sink)
    const running = session.deliver({ operationId: 'op-9', trigger: { kind: 'post', postId: 'p1', roomId: 'room-1' }, body: 'x', catchUp: '' }, new AbortController().signal)
    await until(() => sink.approvals.length, (count) => count === 1, 'the turn\'s approval to reach the sink')
    assert.equal(sink.approvals[0]?.dispatchId, undefined, 'the turn\'s card names no dispatch')
    assert.equal(sink.approvals[0]?.turnOpId, 'op-9')
    // A worker token with that dispatch id has no live worker → denied; the turn's own request (no dispatchId) is answered by the turn.
    assert.deepEqual(await built.backend.prompt('bot-1', { ...wire({ ...BASH, tool_use_id: 'w' }), dispatchId: 'disp_none' }), denyReply('no worker of this bot is running for this dispatch'))
    assert.deepEqual(await built.backend.prompt('bot-1', wire(BASH)), { behavior: 'allow', updatedInput: BASH.input })
    await session.cancel('done')
    await running.catch(() => undefined)
  })
})
