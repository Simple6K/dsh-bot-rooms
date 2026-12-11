/**
 * Worker backends (S6, design 3.5 `BotBackend.openWorker`, ADR-13, A5 F5 / F12 / F14): the
 * dsh-agent adapter's worker session — an independent agent on the worktree cwd with the worker
 * preamble as persona, the worker tools registered under `workerDispatchId`, approvals refused,
 * the task as first followup, `onStatus` idle / error when the run ends, cancel + dispose — and
 * the cli-acp worker (process on the worktree, CLI contract in the prompt, `onStatus` idle after
 * its turn). The bot session path is covered for the two scope mounts (tools + home skills).
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, type BackendSink, type BotBackendInput, type ToolRegistrar } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { createDshAgentBackend, workerPreamble } from '../../host/backends/dsh-agent/index.ts'
import type { SkillMount } from '../../host/ports.ts'
import { createNodeSpawn, fakeAcpServer } from '../cli-acp/helpers/node-spawn.ts'
import { createCliAcpBackend, type CliAcpLimits } from '../../host/backends/cli-acp/index.ts'

/* -------------------------------------------------------------------- fake agent registry */

interface FakeAgent {
  readonly session: { readonly id: string }
  followup(message: unknown): void
  whenIdle(): Promise<void>
  cancel(cause: unknown): void
  readonly followups: unknown[]
  readonly cancels: unknown[]
  idle: Promise<void>
  resolveIdle(): void
  rejectIdle(error: Error): void
}

interface FakeHandle {
  readonly agent: FakeAgent
  disposed: number
  dispose(): Promise<void>
}

interface CreateOptions {
  readonly sessionId: string
  readonly meta?: { readonly cwd?: string } | undefined
  readonly setup?: ((agentCtx: FakeAgentCtx, agent: FakeAgent) => void) | undefined
}

/** What the agent scope offered to `setup`: persona sections, event listeners, the registrar's view. */
interface FakeAgentCtx {
  readonly sections: Array<{ name: string; order: string; text: string }>
  readonly listeners: Map<string, (...args: unknown[]) => unknown>
  readonly systemPrompt: {
    section(section: { name: string; order: string; text: string }): void
    getSectionOrder(anchor: string): string
  }
  on(name: string, listener: (...args: unknown[]) => unknown): () => void
}

function fakeAgentRegistry(options: { readonly rejectCreate?: Error | undefined } = {}) {
  const creates: CreateOptions[] = []
  const handles: FakeHandle[] = []
  const agents: FakeAgent[] = []
  const contexts: FakeAgentCtx[] = []
  const registry = {
    async create(create: CreateOptions): Promise<FakeHandle> {
      if (options.rejectCreate !== undefined) throw options.rejectCreate
      creates.push(create)
      let resolveIdle: () => void = () => undefined
      let rejectIdle: (error: Error) => void = () => undefined
      const idle = new Promise<void>((resolve, reject) => { resolveIdle = resolve; rejectIdle = reject })
      const agent: FakeAgent = {
        session: { id: create.sessionId },
        followup: (message) => { agent.followups.push(message) },
        whenIdle: () => idle,
        cancel: (cause) => { agent.cancels.push(cause) },
        followups: [], cancels: [], idle,
        resolveIdle: () => { resolveIdle() },
        rejectIdle: (error) => { rejectIdle(error) },
      }
      const sections: FakeAgentCtx['sections'] = []
      const listeners = new Map<string, (...args: unknown[]) => unknown>()
      const agentCtx: FakeAgentCtx = {
        sections, listeners,
        systemPrompt: {
          section: (section) => { sections.push(section) },
          getSectionOrder: (anchor) => `after:${anchor}`,
        },
        on: (name, listener) => { listeners.set(name, listener); return () => { listeners.delete(name) } },
      }
      contexts.push(agentCtx)
      agents.push(agent)
      const handle: FakeHandle = {
        agent, disposed: 0,
        async dispose() { handle.disposed += 1 },
      }
      handles.push(handle)
      create.setup?.(agentCtx, agent)
      return handle
    },
    async resume(): Promise<FakeHandle> { throw new Error('not used') },
  }
  return { registry, creates, handles, agents, contexts }
}

/** The `ctx` the adapter reads: `on` for session events, `get('agents')` for the registry. */
function fakeCtx(registry: unknown, services: Record<string, unknown> = { agents: registry }) {
  return {
    on: () => () => undefined,
    get: (name: string) => services[name] as unknown,
  } as never
}

const bot: Bot = {
  id: 'bot_worker', name: 'Ada', avatarColor: '#000000', homeDir: '/home/ada', workingDirs: ['/repos/alpha'], agent: { kind: 'dsh-agent' }, paused: false,
}
const input: BotBackendInput = { bot, cwd: '/repos/alpha/.agents/worktrees/x' }
const sinkOf = () => {
  const statuses: Array<{ kind: string; reason?: string }> = []
  const approvals: string[] = []
  const sink: BackendSink = {
    onStatus: (state) => { statuses.push(state) },
    onApproval: async (request) => { approvals.push(request.toolName); return 'unavailable' },
    onProgress: async () => undefined,
  }
  return { sink, statuses, approvals }
}

function backend(t: TestContext, registryOptions: { readonly rejectCreate?: Error | undefined } = {}, extra: { readonly registrar?: ToolRegistrar; readonly skills?: SkillMount } = {}) {
  const fake = fakeAgentRegistry(registryOptions)
  const adapter = createDshAgentBackend({
    ctx: fakeCtx(fake.registry),
    readSoul: async () => 'You are Ada.',
    readMemory: async () => '',
    ...(extra.registrar === undefined ? {} : { registrar: extra.registrar }),
    ...(extra.skills === undefined ? {} : { skills: extra.skills }),
    log: () => undefined,
  })
  t.after(async () => { await (adapter as { dispose(): Promise<void> }).dispose() })
  return { adapter, ...fake }
}

describe('dsh-agent worker session', () => {
  it('opens an independent agent on the worktree with the worker preamble, worker tools under workerDispatchId and the task as first followup; idle → onStatus(idle) and dispose', async (t) => {
    const bindings: Array<{ scope: unknown; botId: string; binding: unknown }> = []
    const { adapter, creates, contexts, handles, agents } = backend(t, {}, { registrar: { register: (scope, botId, binding) => { bindings.push({ scope, botId, binding }) } } })
    const { sink, statuses, approvals } = sinkOf()
    const session = await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'fix the flaky test', dispatchId: 'disp_1', sink })
    assert.equal(creates.length, 1)
    assert.match(creates[0]!.sessionId, /^bot-rooms-worker-disp_1-/)
    assert.equal(creates[0]!.meta?.cwd, input.cwd, 'the worker cwd is the worktree (R6)')
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0]!.botId, bot.id)
    assert.equal((bindings[0]!.binding as { sessionId: string; workerDispatchId: string }).workerDispatchId, 'disp_1')
    assert.equal((bindings[0]!.binding as { sessionId: string }).sessionId, creates[0]!.sessionId)
    assert.equal(bindings[0]!.scope, contexts[0], 'the tools went into the worker agent scope')
    const section = contexts[0]!.sections[0]!
    assert.equal(section.name, 'bot-rooms:worker:disp_1')
    assert.equal(section.order, 'after:DEPLOYMENT_PERSONA_PREFIX')
    assert.equal(section.text, workerPreamble({ botName: 'Ada', task: 'fix the flaky test', worktreePath: input.cwd!, dispatchId: 'disp_1' }))
    assert.match(section.text, /bot-rooms_worker_done/u)
    assert.match(section.text, /## Task\nfix the flaky test/u)
    const followup = agents[0]!.followups[0] as { content: Array<{ type: string; text: string }> }
    assert.equal(followup.content[0]?.text, 'fix the flaky test')
    // Workers never ask a human (F8): the approval listener refuses without consulting the sink.
    assert.equal(await contexts[0]!.listeners.get('approval/request')!({ toolName: 'bash' }, async () => 'allowed-once'), 'unavailable')
    assert.deepEqual(approvals, [])
    assert.deepEqual(statuses, [])
    assert.equal(handles[0]!.disposed, 0)
    agents[0]!.resolveIdle()
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }])
    assert.equal(handles[0]!.disposed, 1, 'a worker agent is disposed once its run ended (never resumed)')
    void session
  })

  it('a failing run reports onStatus(error) with the reason and still disposes; a cancel cancels the agent, reports nothing and ignores a late idle', async (t) => {
    const { adapter, agents, handles } = backend(t)
    const crashed = sinkOf()
    await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'a', dispatchId: 'disp_a', sink: crashed.sink })
    agents[0]!.rejectIdle(new Error('model unavailable'))
    await waitForStatus(crashed.statuses)
    assert.deepEqual(crashed.statuses, [{ kind: 'error', reason: 'model unavailable' }])
    assert.equal(handles[0]!.disposed, 1)

    const cancelled = sinkOf()
    const session = await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'b', dispatchId: 'disp_b', sink: cancelled.sink })
    await session.cancel('plugin disposed')
    assert.equal((agents[1]!.cancels[0] as { reason: string }).reason, 'plugin disposed')
    assert.equal(handles[1]!.disposed, 1)
    agents[1]!.resolveIdle()
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    assert.deepEqual(cancelled.statuses, [], 'a cancel never reports a status')
    await session.cancel('again')
    assert.equal(agents[1]!.cancels.length, 2, 'cancel is forwarded; dispose still once')
    assert.equal(handles[1]!.disposed, 1)
  })

  it('no agent registry → BackendOpenError(no-factory); a rejecting create → BackendOpenError(config) carrying the message; a worker without dispatch id → config', async (t) => {
    const none = createDshAgentBackend({ ctx: fakeCtx(undefined, {}), readSoul: async () => '', readMemory: async () => '' })
    await assert.rejects(none.openWorker(input, { worktreePath: '/w', task: 't', dispatchId: 'd', sink: sinkOf().sink }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory')
    const { adapter } = backend(t, { rejectCreate: new Error('NO_FACTORY: no agent loop') })
    await assert.rejects(adapter.openWorker(input, { worktreePath: '/w', task: 't', dispatchId: 'd', sink: sinkOf().sink }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'no-factory' && /NO_FACTORY/u.test(error.message))
    const ok = backend(t)
    await assert.rejects(ok.adapter.openWorker(input, { worktreePath: '/w', task: 't', sink: sinkOf().sink }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /dispatch id/u.test(error.message))
    assert.equal(ok.creates.length, 0, 'nothing is created before the identity check')
  })

  it('dispose() cancels every live worker; the F12 budget is left to host/dispatch (the adapter only reports what it sees)', async (t) => {
    const { adapter, agents, handles } = backend(t, {})
    await adapter.openWorker(input, { worktreePath: '/w', task: 'a', dispatchId: 'disp_1', sink: sinkOf().sink })
    await adapter.openWorker(input, { worktreePath: '/w', task: 'b', dispatchId: 'disp_2', sink: sinkOf().sink })
    await (adapter as { dispose(): Promise<void> }).dispose()
    assert.deepEqual(agents.map((agent) => (agent.cancels[0] as { reason: string }).reason), ['plugin disposed', 'plugin disposed'])
    assert.deepEqual(handles.map((handle) => handle.disposed), [1, 1])
  })

  it('bot session: setup registers the bot tools with no worker binding and mounts the home skills into the same agent scope', async (t) => {
    const seen: Array<{ scope: unknown; botId: string; binding: unknown }> = []
    const mounts: Array<{ scope: unknown; botId: string }> = []
    const { adapter, contexts } = backend(t, {}, {
      registrar: { register: (scope, botId, binding) => { seen.push({ scope, botId, binding }) } },
      skills: { attach: (scope, botId) => { mounts.push({ scope, botId }) } },
    })
    const session = await adapter.open(input, sinkOf().sink)
    assert.equal(seen.length, 1)
    assert.equal(seen[0]!.botId, bot.id)
    assert.equal((seen[0]!.binding as { workerDispatchId: undefined }).workerDispatchId, undefined)
    assert.equal((seen[0]!.binding as { sessionId: string }).sessionId.length > 0, true, 'the session id comes from the agent, not from us')
    void session
    assert.deepEqual(mounts.map((mount) => [mount.scope === contexts[0], mount.botId]), [[true, bot.id]])
    assert.equal(contexts[0]!.sections[0]!.name, `bot-rooms:persona:${bot.id}`)
  })
})

async function waitForStatus(statuses: unknown[], count = 1): Promise<void> {
  const deadline = Date.now() + 2_000
  while (statuses.length < count) {
    if (Date.now() > deadline) throw new Error('waitForStatus timed out')
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}

/* -------------------------------------------------------------------- cli-acp worker */

describe('cli-acp worker session', () => {
  it('spawns one process on the worktree with the CLI contract in the prompt and the dispatch id in the env; the run ending reports onStatus(idle)', async (t) => {
    const spawn = createNodeSpawn()
    const limits: Partial<CliAcpLimits> = { handshakeTimeoutMs: 5_000, cancelGraceMs: 1_000, eofGraceMs: 500, terminateGraceMs: 500, idleDisposeMs: 60_000, idleRecheckMs: 50 }
    const statuses: Array<{ kind: string; reason?: string }> = []
    const adapter = createCliAcpBackend({
      spawn, limits, cliPath: '/pkg/bin/bot-rooms.mjs',
      readSoul: async () => '', readMemory: async () => '',
      log: () => undefined,
    })
    const worktree = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-worker-'))
    t.after(async () => { await adapter.dispose(); await rm(worktree, { recursive: true, force: true }) })
    const cliBot: Bot = { ...bot, agent: { kind: 'cli-acp', command: process.execPath, args: [fakeAcpServer, '--mode', 'echo', '--echo-full'] } }
    const session = await adapter.openWorker({ bot: cliBot, cwd: worktree }, {
      worktreePath: worktree, task: 'run the tests', dispatchId: 'disp_9',
      sink: { onStatus: (state) => { statuses.push(state) }, onApproval: async () => 'unavailable', onProgress: async () => undefined },
    })
    assert.equal(spawn.calls.length, 1)
    assert.equal(spawn.calls[0]!.spec.cwd, worktree)
    assert.equal(spawn.calls[0]!.spec.env?.DSH_BOT_ROOMS_BOT_ID, bot.id)
    assert.equal(spawn.calls[0]!.spec.env?.DSH_BOT_ROOMS_DISPATCH_ID, 'disp_9')
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }], 'echo mode ends its turn without a report → idle, which host/dispatch turns into unknown (F14)')
    await session.cancel('test done')
  })
})
