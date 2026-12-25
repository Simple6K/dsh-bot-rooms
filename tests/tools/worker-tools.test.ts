/**
 * Worker-scope tools (design 3.5 worker contract, I8, Orca ⑥): `worker_done` takes effect once for
 * the bound dispatch, `worker_shell` runs only in that dispatch's worktree while it is running,
 * and the Facade's failure codes read as instructions.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createToolRegistrar, TOOL_LIMITS, type ShellRunner } from '../../host/tools/index.ts'
import { createFakeFacade, captureScope, invoke, type Outcome } from './helpers.ts'
import type { Dispatch, PreviousRound } from '../../shared/domain/types.ts'

const running: Dispatch = {
  id: 'disp-1', roomId: 'room-1', botId: 'bot-1', itemId: 'item-1', repo: '/repo', task: 't', branch: 'bot-rooms/disp-1',
  worktreePath: '/repo/.agents/worktrees/disp-1', baseCommit: 'abc', state: 'running', worker: { pid: undefined, sessionId: 'sess-w' },
  progressPostId: 'post-w', startedAt: 0, settledAt: undefined, reason: undefined, followUpOf: undefined,
}

function rig(options: { readonly dispatch?: Dispatch; readonly report?: (args: readonly unknown[]) => Promise<void>; readonly shell?: ShellRunner; readonly previousRound?: PreviousRound } = {}) {
  const fake = createFakeFacade((call) => {
    if (call.module === 'dispatch' && call.method === 'get') return options.dispatch ?? running
    if (call.module === 'dispatch' && call.method === 'report') return options.report === undefined ? Promise.resolve() : options.report(call.args)
    if (call.module === 'dispatch' && call.method === 'progress') return Promise.resolve()
    if (call.module === 'dispatch' && call.method === 'previousRound') return Promise.resolve(options.previousRound)
    return Promise.resolve()
  })
  const shellCalls: Parameters<ShellRunner>[0][] = []
  const shell: ShellRunner = options.shell ?? (async (request) => { shellCalls.push(request); return { exitCode: 0, signal: null, stdout: 'ok', stderr: '', truncated: false, timedOut: false } })
  const registrar = createToolRegistrar({ facade: fake.facade, shell, now: () => 5 })
  const scope = captureScope()
  registrar.register(scope.scope, 'bot-1', { sessionId: 'sess-w', workerDispatchId: 'disp-1' })
  const call = <T = unknown>(name: string, args: unknown): Promise<Outcome<T>> => invoke<T>(scope.definitions, name, args)
  return { call, calls: fake.calls, shellCalls, registrar, definitions: scope.definitions }
}

const text = (outcome: Outcome<unknown>): string => {
  assert.equal(outcome.ok, false)
  return outcome.error.message
}

describe('worker tools', () => {
  it('worker_done reports once for the bound dispatch with the validated outcome and releases the binding', async () => {
    const r = rig()
    const outcome = await r.call('bot-rooms_worker_done', { outcome: 'failed', subject: 'tests red', body: 'did, found, remains', dispatch_id: 'other', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.deepEqual(outcome.value, { ok: true, dispatch_id: 'disp-1', outcome: 'failed' })
    assert.deepEqual(r.calls.find((call) => call.method === 'report')?.args, ['disp-1', { dispatchId: 'disp-1', outcome: 'failed', subject: 'tests red', body: 'did, found, remains' }])
    assert.equal(r.registrar.workerBindingOf('sess-w'), undefined)
    // The outcome vocabulary is part of the schema: anything else never reaches the Facade.
    const bad = await rig().call('bot-rooms_worker_done', { outcome: 'partial', subject: 's', body: 'b' })
    assert.match(text(bad), /invalid arguments/u)
    const empty = await rig().call('bot-rooms_worker_done', { outcome: 'succeeded', subject: '  ', body: 'b' })
    assert.match(text(empty), /subject must be 1..200/u)
  })

  it('a second worker_done, an unknown outcome at the Facade and an unknown dispatch are spelled out (F13)', async () => {
    const twice = rig({ report: async () => { throw new BotRoomsError('AlreadyReported', 'disp-1 is succeeded') } })
    assert.match(text(await twice.call('bot-rooms_worker_done', { outcome: 'succeeded', subject: 's', body: 'b' })), /already reported.*once per dispatch/u)
    assert.equal(twice.registrar.workerBindingOf('sess-w')?.dispatchId, 'disp-1')
    const invalid = rig({ report: async () => { throw new BotRoomsError('InvalidOutcome', 'partial') } })
    assert.match(text(await invalid.call('bot-rooms_worker_done', { outcome: 'succeeded', subject: 's', body: 'b' })), /succeeded or failed/u)
    // The Facade is the once-only authority (I8): an UnknownDispatch from `report` is mapped too.
    const gone = rig({ report: async () => { throw new BotRoomsError('UnknownDispatch', 'disp-1') } })
    assert.match(text(await gone.call('bot-rooms_worker_done', { outcome: 'succeeded', subject: 's', body: 'b' })), /No dispatch/u)
  })

  it('worker_shell runs in the bound worktree with the default timeout; a cwd argument is ignored; the result is passed through', async () => {
    const r = rig()
    const outcome = await r.call<{ exit_code: number; stdout: string; timed_out: boolean }>('bot-rooms_worker_shell', { command: 'pnpm test', cwd: '/etc' })
    assert.equal(outcome.ok, true)
    if (outcome.ok) {
      assert.equal(outcome.value.exit_code, 0)
      assert.equal(outcome.value.stdout, 'ok')
      assert.equal(outcome.value.timed_out, false)
    }
    assert.equal(r.shellCalls[0]?.cwd, running.worktreePath)
    assert.equal(r.shellCalls[0]?.timeoutMs, TOOL_LIMITS.shellDefaultTimeoutMs)
    assert.equal(r.shellCalls[0]?.maxOutputChars, TOOL_LIMITS.shellOutputMax)
    await r.call('bot-rooms_worker_shell', { command: 'x', timeout_ms: 5_000 })
    assert.equal(r.shellCalls[1]?.timeoutMs, 5_000)
  })

  it('worker_shell refuses a timeout out of range before running, and a finished dispatch (AlreadyReported)', async () => {
    const r = rig()
    assert.match(text(await r.call('bot-rooms_worker_shell', { command: 'x', timeout_ms: TOOL_LIMITS.shellMaxTimeoutMs + 1 })), /timeout_ms must be/u)
    assert.match(text(await r.call('bot-rooms_worker_shell', { command: 'x', timeout_ms: 0 })), /timeout_ms must be/u)
    assert.equal(r.shellCalls.length, 0)
    const done = rig({ dispatch: { ...running, state: 'failed' } })
    assert.match(text(await done.call('bot-rooms_worker_shell', { command: 'x' })), /already reported/u)
    assert.equal(done.shellCalls.length, 0)
  })

  it('a shell that cannot start is an unexpected failure (logged, surfaced); a vanished dispatch is UnknownDispatch before any shell runs', async () => {
    const logs: string[] = []
    let shellCalls = 0
    const fake = createFakeFacade((call) => (call.module === 'dispatch' && call.method === 'get' ? undefined : Promise.resolve()))
    const registrar = createToolRegistrar({ facade: fake.facade, shell: async () => { shellCalls += 1; throw new Error('spawn failed') }, log: (event) => { logs.push(event) } })
    const scope = captureScope()
    registrar.register(scope.scope, 'bot-1', { sessionId: 'sess-w', workerDispatchId: 'disp-1' })
    const gone = await invoke(scope.definitions, 'bot-rooms_worker_shell', { command: 'x' })
    assert.equal(gone.ok, false)
    if (!gone.ok) assert.match(gone.error.message, /No dispatch/u)
    assert.equal(shellCalls, 0)
    assert.equal(logs.includes('tools.failed'), false)

    const boom = rig({ shell: async () => { throw new Error('spawn failed') } })
    const failed = await boom.call('bot-rooms_worker_shell', { command: 'x' })
    assert.equal(failed.ok, false)
    if (!failed.ok) assert.match(failed.error.message, /unexpected failure: spawn failed/u)

    const r = rig()
    assert.equal((await r.call('bot-rooms_progress_update', { step: 'step 1', dispatch_id: 'other' })).ok, true)
    assert.deepEqual(r.calls.find((call) => call.method === 'progress')?.args, ['disp-1', { at: 5, text: 'step 1' }])
  })
})

describe('worker tools · worker_prev_round (design 010 S3)', () => {
  const previous: PreviousRound = {
    round: 1, task: 'fix the flaky test', state: 'failed', report: 'tests still red', lastSteps: ['step 1', 'step 2'],
    commits: ['abc123 fix the footer', 'def456 add a test'], branch: 'bot-rooms/disp-0', baseCommit: 'abc',
  }

  it('reads the previous round of the bound dispatch: no arguments, and any dispatch_id argument decides nothing', async () => {
    const r = rig({ previousRound: previous })
    const outcome = await r.call('bot-rooms_worker_prev_round', { dispatch_id: 'other', prev_dispatch_id: 'disp-9', bot_id: 'bot-2' })
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.deepEqual(outcome.value, { previous })
    assert.deepEqual(r.calls.filter((call) => call.method === 'previousRound').map((call) => call.args), [['disp-1']])
    // The host leaves a D4 cancel's reason out of the report; `undefined` is not a lossless JSON value, so the model reads null.
    const d4 = rig({ previousRound: { ...previous, report: undefined } })
    const cancelled = await d4.call<{ previous: { readonly report: string | null } }>('bot-rooms_worker_prev_round', {})
    assert.equal(cancelled.ok && cancelled.value.previous.report, null)
  })

  it('the tool declares no parameter at all: the previous round is the scope binding\'s, so another lineage is unreachable', () => {
    const tool = rig().definitions.get('bot-rooms_worker_prev_round')
    assert.ok(tool !== undefined)
    assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), [])
    assert.match(tool.description, /null when you are the first round/u)
    assert.match(tool.description, /commits of the whole task/u)
  })

  it('a first round answers previous: null; a settled dispatch is refused (AlreadyReported) before the Facade is asked for a round', async () => {
    const r = rig()
    const outcome = await r.call('bot-rooms_worker_prev_round', {})
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.deepEqual(outcome.value, { previous: null })
    assert.deepEqual(r.calls.filter((call) => call.method === 'previousRound').map((call) => call.args), [['disp-1']])
    const done = rig({ dispatch: { ...running, state: 'succeeded' } })
    assert.match(text(await done.call('bot-rooms_worker_prev_round', {})), /already reported/u)
    assert.equal(done.calls.filter((call) => call.method === 'previousRound').length, 0)
  })
})

describe('shell runner', () => {
  it('scrubs credential-shaped and DSH_* names from the environment', async () => {
    const { scrubbedEnv } = await import('../../host/tools/shell.ts')
    const env = scrubbedEnv({ PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 't', DSH_HOME: '/d', dsh_profile: 'p', my_secret: 's', SAFE: '1' })
    assert.deepEqual(env, { PATH: '/bin', HOME: '/h', SAFE: '1' })
  })

  it('runs /bin/sh -c in the worktree, keeps the tail of a long output and reports a timeout', async () => {
    const { createShellRunner } = await import('../../host/tools/shell.ts')
    const seen: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = []
    let reply: 'ok' | 'timeout' = 'ok'
    const execFile = ((file: string, args: readonly string[], options: Record<string, unknown>, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
      seen.push({ file, args, options })
      queueMicrotask(() => {
        if (reply === 'timeout') {
          const error = Object.assign(new Error('killed'), { killed: true, code: null, signal: 'SIGKILL' })
          callback(error, '', '')
        } else {
          callback(null, 'x'.repeat(20), 'e')
        }
      })
      return { kill: () => true, once: () => undefined } as unknown as ReturnType<typeof import('node:child_process').execFile>
    })
    const runner = createShellRunner({ execFile: execFile as never, env: { PATH: '/bin', API_KEY: 'k' } })
    const result = await runner({ cwd: '/wt', command: 'echo hi', timeoutMs: 1_000, maxOutputChars: 10 })
    assert.equal(result.exitCode, 0)
    assert.equal(result.truncated, true)
    assert.ok(result.stdout.startsWith('…'))
    assert.equal(result.stdout.length, 11)
    assert.deepEqual(seen[0]?.args, ['-c', 'echo hi'])
    assert.equal(seen[0]?.options.cwd, '/wt')
    assert.deepEqual(seen[0]?.options.env, { PATH: '/bin' })
    reply = 'timeout'
    const timedOut = await runner({ cwd: '/wt', command: 'sleep 9', timeoutMs: 5, maxOutputChars: 10 })
    assert.equal(timedOut.timedOut, true)
    assert.equal(timedOut.exitCode, null)
    assert.equal(timedOut.signal, 'SIGKILL')
  })
})
