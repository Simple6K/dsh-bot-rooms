/**
 * Worker backends (S6, design 3.5 `BotBackend.openWorker`, ADR-13, A5 F5 / F12 / F14): the
 * dsh-agent adapter's worker session — an independent agent on the worktree cwd with the worker
 * preamble as persona, the worker tools registered under `workerDispatchId`, approvals refused,
 * the task as first followup, `onStatus` idle / error when the run ends, cancel + dispose — and
 * the cli-acp worker (process on the worktree, CLI contract in the prompt, `onStatus` idle after
 * its turn). The bot session path is covered for the two scope mounts (tools + home skills).
 */
import { TASK_ITEMS_RULE } from '../../host/backends/itemRule.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
import { createToolRegistrar, TOOL_NAMES, type ShellRunner } from '../../host/tools/index.ts'
import { captureScope, createFakeFacade } from '../tools/helpers.ts'

const quietShell: ShellRunner = async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false })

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

interface ResumeOptions {
  readonly resumeSessionId: string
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

function fakeAgentRegistry(options: { readonly rejectCreate?: Error | undefined; readonly rejectResume?: Error | undefined; readonly rejectFollowup?: Error | undefined } = {}) {
  const creates: CreateOptions[] = []
  const resumes: ResumeOptions[] = []
  const handles: FakeHandle[] = []
  const agents: FakeAgent[] = []
  const contexts: FakeAgentCtx[] = []
  /** One agent on a fresh scope: what both `create` and `resume` hand back (the resumed one keeps the stored session's id). */
  const open = (sessionId: string, setup: ((agentCtx: FakeAgentCtx, agent: FakeAgent) => void) | undefined): FakeHandle => {
    let resolveIdle: () => void = () => undefined
    let rejectIdle: (error: Error) => void = () => undefined
    const idle = new Promise<void>((resolve, reject) => { resolveIdle = resolve; rejectIdle = reject })
    const agent: FakeAgent = {
      session: { id: sessionId },
      // `rejectFollowup`: an agent that refuses the message synchronously (design 010 L36 — the real `followup` is a sync void).
      followup: (message) => { if (options.rejectFollowup !== undefined) throw options.rejectFollowup; agent.followups.push(message) },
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
    setup?.(agentCtx, agent)
    return handle
  }
  const registry = {
    async create(create: CreateOptions): Promise<FakeHandle> {
      if (options.rejectCreate !== undefined) throw options.rejectCreate
      creates.push(create)
      return open(create.sessionId, create.setup)
    },
    // Like the real registry: the resumed agent's scope is new (setup runs again) and its session id is the stored one's.
    async resume(resume: ResumeOptions): Promise<FakeHandle> {
      resumes.push(resume)
      if (options.rejectResume !== undefined) throw options.rejectResume
      return open(resume.resumeSessionId, resume.setup)
    },
  }
  return { registry, creates, resumes, handles, agents, contexts }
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

function backend(t: TestContext, registryOptions: { readonly rejectCreate?: Error | undefined; readonly rejectResume?: Error | undefined; readonly rejectFollowup?: Error | undefined } = {}, extra: { readonly registrar?: ToolRegistrar; readonly skills?: SkillMount } = {}) {
  const fake = fakeAgentRegistry(registryOptions)
  const logs: string[] = []
  const adapter = createDshAgentBackend({
    ctx: fakeCtx(fake.registry),
    readSoul: async () => 'You are Ada.',
    readMemory: async () => '',
    ...(extra.registrar === undefined ? {} : { registrar: extra.registrar }),
    ...(extra.skills === undefined ? {} : { skills: extra.skills }),
    log: (event) => { logs.push(event) },
  })
  t.after(async () => { await (adapter as { dispose(): Promise<void> }).dispose() })
  return { adapter, logs, ...fake }
}

describe('dsh-agent worker session', () => {
  it('opens an independent agent on the worktree with the worker preamble, worker tools under workerDispatchId and the task as first followup; idle → onStatus(idle) and dispose; the session id is reported before the open resolves (design 010 R3)', async (t) => {
    const bindings: Array<{ scope: unknown; botId: string; binding: unknown }> = []
    const { adapter, creates, resumes, contexts, handles, agents } = backend(t, {}, { registrar: { register: (scope, botId, binding) => { bindings.push({ scope, botId, binding }) } } })
    const { sink, statuses, approvals } = sinkOf()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'fix the flaky test', dispatchId: 'disp_1', sink, onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) } })
    assert.deepEqual(reported, [{ mode: 'fresh', sessionId: creates[0]!.sessionId }], 'R3: the mode and the agent\'s own id reach host/dispatch with the open')
    assert.equal(resumes.length, 0, 'a round without a session to resume creates')
    assert.equal(creates.length, 1)
    assert.match(creates[0]!.sessionId, /^bot-rooms-worker-disp_1-/)
    assert.equal(creates[0]!.meta?.cwd, input.cwd, 'the worker cwd is the worktree (R6)')
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0]!.botId, bot.id)
    assert.equal((bindings[0]!.binding as { sessionId: string; workerDispatchId: string }).workerDispatchId, 'disp_1')
    assert.equal((bindings[0]!.binding as { sessionId: string }).sessionId, creates[0]!.sessionId)
    assert.equal(bindings[0]!.scope, contexts[0], 'the tools went into the worker agent scope')
    assert.ok(!contexts[0]!.sections.some(s => s.text.includes(TASK_ITEMS_RULE)))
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
    assert.equal(handles[0]!.disposed, 1, 'a worker agent is disposed once its run ended (a later round resumes it by id, it is never kept alive)')
    void session
  })

  it('design 010 R2: `resumeSessionId` resumes the previous round\'s agent (no create, no cwd), re-registers the worker tools under the NEW dispatch id, reports mode resume with the same session id, and the revision is its first followup; cancel → dispose', async (t) => {
    const bindings: Array<{ botId: string; binding: unknown }> = []
    const { adapter, creates, resumes, handles, agents, contexts } = backend(t, {}, { registrar: { register: (_scope, botId, binding) => { bindings.push({ botId, binding }) } } })
    const { sink, statuses } = sinkOf()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker(input, {
      worktreePath: input.cwd!, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_2', sink,
      resumeSessionId: 'bot-rooms-worker-disp_1-aaaa', freshBrief: '## Follow-up (round 2 of 5)\n<pointer>',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    assert.deepEqual(resumes.map((entry) => entry.resumeSessionId), ['bot-rooms-worker-disp_1-aaaa'], 'registry.resume names the stored id and nothing else (no cwd: the stored session keeps its worktree)')
    assert.equal(creates.length, 0, 'nothing is created when the resume takes')
    assert.deepEqual(reported, [{ mode: 'resume', sessionId: 'bot-rooms-worker-disp_1-aaaa' }], 'R2 / R3: the resumed id is the round\'s session id, and the mode says the resume happened')
    assert.equal(bindings.length, 1)
    assert.equal((bindings[0]!.binding as { sessionId: string; workerDispatchId: string }).workerDispatchId, 'disp_2', 'the resumed agent reports progress / worker_done for the NEW round')
    assert.equal((bindings[0]!.binding as { sessionId: string }).sessionId, 'bot-rooms-worker-disp_1-aaaa')
    assert.equal(contexts.length, 1, 'the resumed agent got a fresh scope (setup ran for it)')
    assert.equal(contexts[0]!.sections[0]!.name, 'bot-rooms:worker:disp_2')
    assert.match(contexts[0]!.sections[0]!.text, /## Task\n## Revision \(round 2 of 5\)\nalso fix the docs/u, 'the revision is the resumed agent\'s task text, not the pointer brief')
    const followup = agents[0]!.followups[0] as { content: Array<{ type: string; text: string }> }
    assert.equal(followup.content[0]?.text, '## Revision (round 2 of 5)\nalso fix the docs', 'the revision is the resumed agent\'s next message')
    assert.equal(await contexts[0]!.listeners.get('approval/request')!({ toolName: 'bash' }, async () => 'allowed-once'), 'unavailable', 'the resumed worker still cannot ask')
    assert.deepEqual(statuses, [])
    await session.cancel('superseded by round 3')
    assert.equal(handles[0]!.disposed, 1, 'disposed like any worker session; the transcript stays for the next resume')
    assert.equal((agents[0]!.cancels[0] as { reason: string }).reason, 'superseded by round 3')
  })

  it('design 010 R2 / L32: a resume the registry refuses (no session persistence, a live handle holding the claim, an unknown id) → a fresh agent on the pointer brief, mode fresh with its own id, worker.resumeFailed logged; nothing is pretended', async (t) => {
    const { adapter, creates, resumes, logs, agents, contexts } = backend(t, { rejectResume: new Error('cannot resume: session persistence is not configured') })
    const { sink, statuses } = sinkOf()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker(input, {
      worktreePath: input.cwd!, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_2', sink,
      resumeSessionId: 'bot-rooms-worker-disp_1-gone', freshBrief: '## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_1',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    assert.equal(resumes.length, 1, 'the resume was tried')
    assert.equal(creates.length, 1, 'and answered by a fresh agent')
    assert.match(creates[0]!.sessionId, /^bot-rooms-worker-disp_2-/)
    assert.equal(creates[0]!.meta?.cwd, input.cwd, 'the fallback agent is created on the worktree like any worker')
    assert.deepEqual(reported, [{ mode: 'fresh', sessionId: creates[0]!.sessionId }], 'the bot is told the round is fresh, with the id that really runs')
    assert.match(contexts[0]!.sections[0]!.text, /## Task\n## Follow-up \(round 2 of 5\)\nYou continue the work of dispatch disp_1/u, 'the fallback agent reads the pointer brief, not the revision alone')
    const followup = agents[0]!.followups[0] as { content: Array<{ type: string; text: string }> }
    assert.equal(followup.content[0]?.text, '## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_1')
    assert.ok(logs.includes('worker.resumeFailed'))
    assert.deepEqual(statuses, [])
    agents[0]!.resolveIdle()
    await waitForStatus(statuses)
    void session
  })

  it('design 010 L36: a resumed agent that refuses the revision (`followup` throws) → the open rejects (host/dispatch\'s failOpen: no status, so no unknown settlement and no receipt), the agent is disposed, and the session id was already on its way to the record; a fresh agent refusing its task fails the same way', async (t) => {
    const { adapter, creates, resumes, handles, agents } = backend(t, { rejectFollowup: new Error('inbox closed: agent disposed') })
    const resumed = sinkOf()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    await assert.rejects(adapter.openWorker(input, {
      worktreePath: input.cwd!, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_2', sink: resumed.sink,
      resumeSessionId: 'bot-rooms-worker-disp_1-aaaa', freshBrief: '## Follow-up (round 2 of 5)\n<pointer>',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    }), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /delivering the task to the worker agent failed: inbox closed/u.test(error.message))
    assert.equal(resumes.length, 1, 'the resume took; only the message was refused')
    assert.deepEqual(reported, [{ mode: 'resume', sessionId: 'bot-rooms-worker-disp_1-aaaa' }], 'L36: the record already carries the predecessor\'s session id when the message is refused')
    assert.deepEqual(resumed.statuses, [], 'the round is failed open by host/dispatch — never settled unknown with a receipt for a worker that got no message')
    assert.equal(handles[0]!.disposed, 1, 'the agent is disposed like any ended run; its transcript stays')
    assert.equal(agents[0]!.followups.length, 0)
    const fresh = sinkOf()
    await assert.rejects(adapter.openWorker(input, { worktreePath: input.cwd!, task: 'fix it', dispatchId: 'disp_3', sink: fresh.sink }), (error: unknown) => error instanceof BackendOpenError && /delivering the task/u.test(error.message))
    assert.equal(creates.length, 1)
    assert.deepEqual(fresh.statuses, [])
    assert.equal(handles[1]!.disposed, 1)
  })

  it('a cancel is bounded: an agent whose dispose never settles does not hold the caller (worker.cancelIncomplete logged), the status is still never reported', async (t) => {
    const fake = fakeAgentRegistry()
    const logs: string[] = []
    const adapter = createDshAgentBackend({
      ctx: fakeCtx(fake.registry), readSoul: async () => '', readMemory: async () => '', workerCancelWaitMs: 30,
      log: (event) => { logs.push(event) },
    })
    t.after(async () => { await (adapter as { dispose(): Promise<void> }).dispose() })
    const { sink, statuses } = sinkOf()
    const session = await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'a', dispatchId: 'disp_c', sink })
    fake.handles[0]!.dispose = () => new Promise<void>(() => undefined)
    const started = Date.now()
    await session.cancel('superseded')
    assert.ok(Date.now() - started < 2_000, 'the cancel returned without the dispose')
    assert.ok(logs.includes('worker.cancelIncomplete'))
    assert.deepEqual(statuses, [])
  })

  it('`ended` waits for the real dispose: after a bounded cancel it stays pending until the agent dispose resolves, so a resume never starts on a session still held (design 010 L13 / L31)', async (t) => {
    const fake = fakeAgentRegistry()
    const adapter = createDshAgentBackend({
      ctx: fakeCtx(fake.registry), readSoul: async () => '', readMemory: async () => '', workerCancelWaitMs: 20,
      log: () => undefined,
    })
    t.after(async () => { await (adapter as { dispose(): Promise<void> }).dispose() })
    const { sink } = sinkOf()
    const session = await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'a', dispatchId: 'disp_d', sink })
    let release: () => void = () => undefined
    const originalDispose = fake.handles[0]!.dispose.bind(fake.handles[0]!)
    fake.handles[0]!.dispose = async () => { await originalDispose(); await new Promise<void>((resolve) => { release = resolve }) }
    await session.cancel('superseded')
    fake.agents[0]!.resolveIdle()
    let ended = false
    void session.ended?.then(() => { ended = true })
    await new Promise((resolve) => { setTimeout(resolve, 40).unref?.() })
    assert.equal(ended, false, 'the run chain reached its own finish and is waiting for the dispose the cancel started')
    release()
    await session.ended
    assert.equal(fake.handles[0]!.disposed, 1, 'disposed exactly once by the two finish callers')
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
    assert.equal(contexts[0]!.sections[1]?.name, `bot-rooms:task-items:${bot.id}`)
    assert.equal(contexts[0]!.sections[1]?.text, TASK_ITEMS_RULE)
  })

  it('design 010 S3: a worker\'s scope gets bot-rooms_worker_prev_round (no parameters — the dispatch is the binding) and never the follow-up tool; a bot session the reverse', async (t) => {
    const { facade } = createFakeFacade()
    const tools = createToolRegistrar({ facade, shell: quietShell })
    // The fake agent ctx has no `tools` service: the real registrar is routed to a capturing scope per binding (worker vs bot).
    const workerScope = captureScope()
    const botScope = captureScope()
    const registrar: ToolRegistrar = {
      register: (_scope, botId, binding) => { tools.register(binding?.workerDispatchId === undefined ? botScope.scope : workerScope.scope, botId, binding) },
    }
    const { adapter } = backend(t, {}, { registrar })
    await adapter.openWorker(input, { worktreePath: input.cwd!, task: 'a', dispatchId: 'disp_1', sink: sinkOf().sink })
    const prevRound = workerScope.definitions.get(TOOL_NAMES.workerPrevRound)
    assert.ok(prevRound !== undefined, 'the worker scope offers the previous-round tool')
    assert.deepEqual(Object.keys(prevRound.parameters.properties ?? {}), [], 'it takes no dispatch id: the binding decides')
    assert.deepEqual([...workerScope.definitions.keys()], [...tools.workerToolNames], 'exactly the worker scope list, in order')
    assert.equal(workerScope.definitions.has(TOOL_NAMES.dispatchFollowUp), false, 'a worker does not follow up')
    await adapter.open(input, sinkOf().sink)
    assert.equal(botScope.definitions.has(TOOL_NAMES.workerPrevRound), false, 'a bot session never reads a previous round')
    assert.ok(botScope.definitions.has(TOOL_NAMES.dispatchFollowUp), 'the bot session offers the follow-up tool')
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

/** The fake agent's `--record` file: one line per session method it received (initialize excluded). */
type AcpRecorded = { method: string; sessionId?: string; cwd?: string; promptText?: string }
function recorded(path: string): AcpRecorded[] {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as AcpRecorded)
}
/** The fake appends asynchronously: the entries once at least `count` of them landed. */
async function recordedWhen(path: string, count: number): Promise<AcpRecorded[]> {
  const deadline = Date.now() + 5_000
  for (;;) {
    let entries: AcpRecorded[] = []
    try { entries = recorded(path) } catch { /* not written yet */ }
    if (entries.length >= count) return entries
    if (Date.now() > deadline) throw new Error(`recordedWhen timed out: ${JSON.stringify(entries)}`)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}

describe('cli-acp worker session', () => {
  const limits: Partial<CliAcpLimits> = { handshakeTimeoutMs: 5_000, cancelGraceMs: 1_000, eofGraceMs: 500, terminateGraceMs: 500, idleDisposeMs: 60_000, idleRecheckMs: 50 }
  const sinkOfWorker = () => {
    const statuses: Array<{ kind: string; reason?: string }> = []
    const sink = { onStatus: (state: { kind: string; reason?: string }) => { statuses.push(state) }, onApproval: async () => 'unavailable' as const, onProgress: async () => undefined }
    return { sink, statuses }
  }

  /** `extra.limits` override the shared ones (a short handshake timeout for a hanging load); `extra.mode` is the fake agent's. */
  async function rig(t: TestContext, extra: { readonly mode?: string; readonly limits?: Partial<CliAcpLimits> } = {}) {
    const spawn = createNodeSpawn()
    const logs: string[] = []
    const adapter = createCliAcpBackend({ spawn, limits: { ...limits, ...extra.limits }, cliPath: '/pkg/bin/bot-rooms.mjs', readSoul: async () => '', readMemory: async () => '', log: (event) => { logs.push(event) } })
    const worktree = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-worker-'))
    t.after(async () => { await adapter.dispose(); await rm(worktree, { recursive: true, force: true }) })
    const record = join(worktree, 'acp-record.jsonl')
    const cliBot: Bot = { ...bot, agent: { kind: 'cli-acp', command: process.execPath, args: [fakeAcpServer, '--mode', extra.mode ?? 'echo', '--echo-full', '--record', record] } }
    return { spawn, logs, adapter, worktree, record, cliBot }
  }

  it('spawns one process on the worktree with the CLI contract in the prompt and the dispatch id in the env; the run ending reports onStatus(idle); the new session id is reported before the prompt (design 010 R3)', async (t) => {
    const { spawn, adapter, worktree, record, cliBot } = await rig(t)
    const { sink, statuses } = sinkOfWorker()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker({ bot: cliBot, cwd: worktree }, {
      worktreePath: worktree, task: 'run the tests', dispatchId: 'disp_9', sink,
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    assert.equal(spawn.calls.length, 1)
    assert.equal(spawn.calls[0]!.spec.cwd, worktree)
    assert.equal(spawn.calls[0]!.spec.env?.DSH_BOT_ROOMS_BOT_ID, bot.id)
    assert.equal(spawn.calls[0]!.spec.env?.DSH_BOT_ROOMS_DISPATCH_ID, 'disp_9')
    assert.equal(reported.length, 1)
    assert.equal(reported[0]!.mode, 'fresh')
    assert.match(reported[0]!.sessionId ?? '', /^sess-\d+$/u, 'the id `session/new` answered, with the mode')
    const entries = await recordedWhen(record, 2)
    assert.equal(reported[0]!.sessionId, entries[0]!.sessionId, 'the id is the one the agent answered with')
    assert.equal(entries.some((entry) => entry.method === 'session/load' || entry.method === 'session/resume'), false, 'no resume was asked for')
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }], 'echo mode ends its turn without a report → idle, which host/dispatch turns into unknown (F14)')
    await session.cancel('test done')
  })

  it('design 010 R2: `resumeSessionId` the agent can load → session/load with that id, mode resume, the revision is the prompt; the agent\'s reply is the session\'s own', async (t) => {
    const { adapter, worktree, record, cliBot } = await rig(t)
    const { sink, statuses } = sinkOfWorker()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker({ bot: cliBot, cwd: worktree }, {
      worktreePath: worktree, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_10', sink, resumeSessionId: 'sess-known', freshBrief: '## Follow-up (round 2 of 5)\n<pointer>',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    const entries = await recordedWhen(record, 2)
    assert.deepEqual(entries.map((entry) => entry.method), ['session/load', 'session/prompt'], 'the stored session is loaded, nothing new is created')
    assert.equal(entries[0]!.sessionId, 'sess-known')
    assert.equal(entries[0]!.cwd, worktree)
    assert.deepEqual(reported, [{ mode: 'resume', sessionId: 'sess-known' }], 'R2 / R3: the same id, the mode that ran')
    assert.equal(entries[1]!.promptText?.includes('## Task\n## Revision (round 2 of 5)\nalso fix the docs'), true, 'the revision is the prompt, not the pointer brief')
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }])
    await session.cancel('test done')
  })

  it('design 010 R2 / L29: a session the agent cannot load or resume → the existing session/new fallback, mode fresh with the new id, and the prompt is the pointer brief (not the revision alone)', async (t) => {
    const { adapter, worktree, record, cliBot, logs } = await rig(t)
    const { sink, statuses } = sinkOfWorker()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker({ bot: cliBot, cwd: worktree }, {
      worktreePath: worktree, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_11', sink, resumeSessionId: 'sess-gone', freshBrief: '## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_10',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    const entries = await recordedWhen(record, 4)
    assert.deepEqual(entries.map((entry) => entry.method), ['session/load', 'session/resume', 'session/new', 'session/prompt'], 'the chain tries load, resume, then new')
    assert.ok(logs.includes('backend.sessionReloadFailed') && logs.includes('backend.sessionResumeFailed'))
    assert.equal(reported.length, 1)
    assert.equal(reported[0]!.mode, 'fresh', 'the bot is told the resume did not happen')
    assert.equal(reported[0]!.sessionId, entries[2]!.sessionId, 'the id is the one the round really runs on')
    assert.match(reported[0]!.sessionId ?? '', /^sess-\d+$/u)
    assert.equal(entries[3]!.promptText?.includes('## Task\n## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_10'), true, 'the fallback prompts the pointer brief')
    assert.equal(entries[3]!.promptText?.includes('## Revision (round 2 of 5)'), false)
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }])
    await session.cancel('test done')
  })

  it('design 010 R2 / L29: a session/load (and resume) the agent never answers → the handshake timeouts are a missed resume, not a failed round: the chain reaches session/new, mode fresh on the pointer brief, both timeouts logged; the turn path still rethrows a retryable timeout', async (t) => {
    const { adapter, worktree, record, cliBot, logs } = await rig(t, { mode: 'reload-hang', limits: { handshakeTimeoutMs: 300 } })
    const { sink, statuses } = sinkOfWorker()
    const reported: Array<{ mode: string; sessionId: string | undefined }> = []
    const session = await adapter.openWorker({ bot: cliBot, cwd: worktree }, {
      worktreePath: worktree, task: '## Revision (round 2 of 5)\nalso fix the docs', dispatchId: 'disp_12', sink, resumeSessionId: 'sess-known', freshBrief: '## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_11',
      onSession: (event) => { reported.push({ mode: event.mode, sessionId: event.sessionId }) },
    })
    const entries = await recordedWhen(record, 4)
    assert.deepEqual(entries.map((entry) => entry.method), ['session/load', 'session/resume', 'session/new', 'session/prompt'], 'a hung load and resume both fall through to a new session')
    assert.ok(logs.some((event) => event === 'backend.sessionReloadFailed') && logs.some((event) => event === 'backend.sessionResumeFailed'))
    assert.equal(reported.length, 1)
    assert.equal(reported[0]!.mode, 'fresh', 'the bot learns the resume did not happen — instead of an exception and no mode')
    assert.equal(reported[0]!.sessionId, entries[2]!.sessionId)
    assert.match(reported[0]!.sessionId ?? '', /^sess-\d+$/u)
    assert.equal(entries[3]!.promptText?.includes('## Follow-up (round 2 of 5)\nYou continue the work of dispatch disp_11'), true, 'the fallback prompts the pointer brief')
    await waitForStatus(statuses)
    assert.deepEqual(statuses, [{ kind: 'idle' }])
    await session.cancel('test done')
    // The turn path keeps the retryable open error: `turns` re-opens on it (DECISIONS.md I2-11).
    const turnAdapter = createCliAcpBackend({ spawn: createNodeSpawn(), limits: { ...limits, handshakeTimeoutMs: 300 }, knownSession: () => 'sess-known', cliPath: '/pkg/bin/bot-rooms.mjs', readSoul: async () => '', readMemory: async () => '', log: () => undefined })
    t.after(() => turnAdapter.dispose())
    await assert.rejects(turnAdapter.open({ bot: cliBot, cwd: worktree }, sink), (error: unknown) => error instanceof BackendOpenError && error.retryable && /session\/load timed out after 300 ms/u.test(error.message))
  })
})
