/**
 * `ToolRegistrar` port implementation (design 3.4 `ToolRegistrar` / `ToolContext.botId` rows, 3.5
 * 工具触达, C2 / R4): the bot scope gets exactly the bot tools, a worker scope exactly the worker
 * tools bound to its dispatch, identity comes from the backend's binding, and a failed registration
 * unwinds what landed and surfaces as `ToolRegisterError`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BOT_TOOL_NAMES, TOOL_NAMES, WORKER_TOOL_NAMES, createToolRegistrar, type ShellRunner } from '../../host/tools/index.ts'
import { HANDOFF_REPLY_TOOL } from '../../shared/domain/index.ts'
import { ToolRegisterError } from '../../host/ports.ts'
import { assertRegisterable, captureScope, createFakeFacade, execOf, invoke } from './helpers.ts'

const quietShell: ShellRunner = async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false })

describe('tools/registrar', () => {
  it('a bot scope receives exactly the bot tools; every definition satisfies the dsh register() contract', () => {
    const { facade } = createFakeFacade()
    const logs: string[] = []
    const registrar = createToolRegistrar({ facade, log: (event) => { logs.push(event) } })
    const scope = captureScope()
    registrar.register(scope.scope, 'bot-1')
    assert.deepEqual([...scope.definitions.keys()], [...BOT_TOOL_NAMES])
    // progress_update is the one tool both scopes offer (the worker reports its own steps).
    assert.ok(BOT_TOOL_NAMES.includes(TOOL_NAMES.progressUpdate))
    for (const tool of scope.definitions.values()) assertRegisterable(tool)
    assert.equal(scope.definitions.get(TOOL_NAMES.handoffReply)?.name, HANDOFF_REPLY_TOOL)
    assert.ok(logs.includes('tools.registered'))
    assert.equal(registrar.workerBindingOf('bot-1'), undefined)
  })

  it('a worker scope (binding.workerDispatchId) receives only the worker tools; identity is the binding, never an argument', async () => {
    const running = { id: 'disp-1', botId: 'bot-1', state: 'running', worktreePath: '/repo/.agents/worktrees/disp-1' }
    const { facade, calls } = createFakeFacade((call) =>
      call.module === 'dispatch' && call.method === 'get' ? running : call.module === 'dispatch' && call.method === 'report' ? Promise.resolve() : undefined)
    const shellCalls: Parameters<ShellRunner>[0][] = []
    const registrar = createToolRegistrar({ facade, shell: async (request) => { shellCalls.push(request); return quietShell(request) } })
    const botScope = captureScope()
    registrar.register(botScope.scope, 'bot-1', { sessionId: 'sess-bot', workerDispatchId: undefined })
    const workerScope = captureScope()
    registrar.register(workerScope.scope, 'bot-1', { sessionId: 'sess-worker', workerDispatchId: 'disp-1' })
    assert.deepEqual([...workerScope.definitions.keys()], [...WORKER_TOOL_NAMES])
    for (const tool of workerScope.definitions.values()) assertRegisterable(tool)
    // Worker tools are absent from the bot scope and bot tools from the worker scope.
    assert.equal(botScope.definitions.has(TOOL_NAMES.workerDone), false)
    assert.equal(botScope.definitions.has(TOOL_NAMES.workerShell), false)
    assert.equal(workerScope.definitions.has(TOOL_NAMES.itemAdd), false)
    assert.deepEqual(registrar.workerBindingOf('sess-worker'), { botId: 'bot-1', dispatchId: 'disp-1' })

    // worker_shell runs in the bound dispatch's worktree: a `cwd` / `dispatch_id` argument changes nothing.
    const shell = await invoke(workerScope.definitions, TOOL_NAMES.workerShell, { command: 'pnpm test', cwd: '/elsewhere', dispatch_id: 'other' })
    assert.equal(shell.ok, true)
    assert.equal(shellCalls.at(-1)?.cwd, '/repo/.agents/worktrees/disp-1')
    assert.equal(shellCalls.at(-1)?.command, 'pnpm test')

    // worker_done reports for the bound dispatch and releases the worker-session registration.
    const done = await invoke(workerScope.definitions, TOOL_NAMES.workerDone, { outcome: 'succeeded', subject: 'done', body: 'a, b, c', dispatch_id: 'other' }, execOf({}, 'call_9'))
    assert.equal(done.ok, true)
    assert.deepEqual(calls.find((call) => call.module === 'dispatch' && call.method === 'report')?.args, [
      'disp-1', { dispatchId: 'disp-1', outcome: 'succeeded', subject: 'done', body: 'a, b, c' },
    ])
    assert.equal(registrar.workerBindingOf('sess-worker'), undefined)
  })

  it('a scope without a tools service is a ToolRegisterError (the backend logs it and the turn still runs)', () => {
    const { facade } = createFakeFacade()
    const registrar = createToolRegistrar({ facade })
    assert.throws(() => registrar.register({}, 'bot-1'), (error: unknown) => error instanceof ToolRegisterError && /no tools service/u.test(error.message))
  })

  it('a duplicate name mid-registration unwinds the tools that landed and throws ToolRegisterError', () => {
    const { facade } = createFakeFacade()
    const registrar = createToolRegistrar({ facade })
    const scope = captureScope({ failOn: BOT_TOOL_NAMES[2]! })
    assert.throws(() => registrar.register(scope.scope, 'bot-1'), (error: unknown) =>
      error instanceof ToolRegisterError && /already registered/u.test(error.message))
    assert.deepEqual(scope.disposed, [BOT_TOOL_NAMES[1], BOT_TOOL_NAMES[0]])
    assert.equal(scope.definitions.size, 2)
  })

  it('a worker scope that fails mid-registration also drops its worker-session binding', () => {
    const { facade } = createFakeFacade()
    const registrar = createToolRegistrar({ facade })
    const scope = captureScope({ failOn: WORKER_TOOL_NAMES[2]! })
    assert.throws(() => registrar.register(scope.scope, 'bot-1', { sessionId: 'sess-worker', workerDispatchId: 'disp-1' }), ToolRegisterError)
    assert.deepEqual(scope.disposed, [WORKER_TOOL_NAMES[1], WORKER_TOOL_NAMES[0]])
    assert.equal(registrar.workerBindingOf('sess-worker'), undefined)
  })
})
