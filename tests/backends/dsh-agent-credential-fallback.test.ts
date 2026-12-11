/**
 * dsh-agent backend, bot session: a turn whose model route has no credential (design 3.5 `dsh-agent`
 * column, A5 F1 / F3): the loop's own `agent/error` is what the turn reports, and a missing API key on
 * the default route retries once on the signed-in route's first model. The plugin never reads the
 * credential; it only picks a route that lists models (`agent.model.select`).
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { BackendOpenError, TurnFailed, type BackendSink, type BotBackendInput } from '../../host/ports.ts'
import { createDshAgentBackend, DEFAULT_ACCOUNT_ROUTE, isMissingCredential, needsRoutePick } from '../../host/backends/dsh-agent/index.ts'
import type { Bot } from '../../shared/domain/types.ts'

const MISSING = 'llm-deepseek: no API key for provider route "deepseek"; store DEEPSEEK_API_KEY through the credentials service'

interface FakeAgent {
  readonly session: { readonly id: string }
  readonly followups: unknown[]
  readonly selections: unknown[]
  followup(message: unknown): void
  whenIdle(): Promise<void>
  cancel(): void
  inject(): void
  readonly model: { select(selection: unknown): void }
}

/** What the agent scope offered to `setup`; `on` keeps every listener by name. */
function harness(options: {
  /** Runs on each followup: emits the turn's events, then lets the agent go idle. */
  readonly onFollowup: (agent: FakeAgent, listeners: Map<string, (...args: unknown[]) => unknown>, sessionEvent: (event: unknown) => void, turn: number) => void
}) {
  const rootListeners = new Map<string, (...args: unknown[]) => unknown>()
  let sessionEvent: (event: unknown) => void = () => undefined
  let turn = 0
  const agent: FakeAgent = {
    session: { id: 'bot-rooms-bot_1-session' },
    followups: [], selections: [],
    followup: (message) => { agent.followups.push(message); turn += 1; options.onFollowup(agent, listeners, (event) => sessionEvent(event), turn) },
    whenIdle: () => new Promise<void>((resolve) => { setTimeout(resolve, 0) }),
    cancel: () => undefined,
    inject: () => undefined,
    model: { select: (selection) => { agent.selections.push(selection) } },
  }
  const listeners = new Map<string, (...args: unknown[]) => unknown>()
  const agentCtx = {
    systemPrompt: { section: () => undefined, getSectionOrder: (anchor: string) => `after:${anchor}` },
    on: (name: string, listener: (...args: unknown[]) => unknown) => { listeners.set(name, listener); return () => undefined },
  }
  const registry = {
    async create(create: { sessionId: string; meta?: object; setup?: (ctx: typeof agentCtx, agent: FakeAgent) => void }) {
      assert.match(create.sessionId, /^bot-rooms-bot_\d+-/)
      create.setup?.(agentCtx, agent)
      return { agent, async dispose() { undefined } }
    },
    async resume(): Promise<never> { throw new Error('not used') },
  }
  const services: Record<string, unknown> = { agents: registry }
  const ctx = {
    on: (name: string, listener: (...args: unknown[]) => unknown) => { rootListeners.set(name, listener); return () => undefined },
    get: (name: string) => services[name] as unknown,
  } as never
  
  return { agent, agentCtx, listeners, ctx, rootListeners, services, bindSessionEvent: () => { sessionEvent = (event) => { rootListeners.get('session/event')?.({ id: agent.session.id }, event) } } }
}

const bot: Bot = {
  id: 'bot_1', name: 'Ada', avatarColor: '#000000', homeDir: '/home/ada', workingDirs: ['/repos/alpha'], agent: { kind: 'dsh-agent' }, paused: false,
}
const input: BotBackendInput = { bot, cwd: '/repos/alpha' }
const sink: BackendSink = { onStatus: () => undefined, onApproval: async () => 'unavailable', onProgress: async () => undefined }
const turnInput = { operationId: 'turn:p_1:bot_1', trigger: { kind: 'post' as const, postId: 'p_1', roomId: 'room_1' }, body: '@Ada hello', catchUp: '' }

function adapter(t: TestContext, h: ReturnType<typeof harness>, extra: { accountFallback?: false | { provider: string }; models?: string[]; llm?: unknown } = {}) {
  const created = createDshAgentBackend({
    ctx: h.ctx,
    readSoul: async () => 'You are Ada.',
    readMemory: async () => '',
    log: () => undefined,
    ...(extra.accountFallback === undefined ? {} : { accountFallback: extra.accountFallback }),
    ...(extra.models === undefined ? {} : { listModels: async (provider: string) => (provider === DEFAULT_ACCOUNT_ROUTE ? (extra.models ?? []).map((id) => ({ id })) : []) }),
  })
  t.after(async () => { await (created as { dispose(): Promise<void> }).dispose() })
  return created
}

describe('dsh-agent bot session: model route without a credential', () => {
  it('reports the loop\'s own failure instead of a generic "no text reply" (agent/error)', async (t) => {
    const h = harness({ onFollowup: (_agent, listeners) => { listeners.get('agent/error')?.({ error: Object.assign(new Error('provider returned 503'), { code: 'PROVIDER_ERROR' }) }) } })
    const session = await adapter(t, h).open(input, sink)
    await assert.rejects(session.deliver(turnInput, new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /503/.test(error.message))
  })

  it('a missing API key on the default route retries once on the signed-in route\'s first model and returns that reply', async (t) => {
    const h = harness({
      onFollowup: (_agent, listeners, sessionEvent, turn) => {
        if (turn === 1) { listeners.get('agent/error')?.({ error: Object.assign(new Error(MISSING), { code: 'MISSING_CREDENTIAL' }) }); return }
        sessionEvent({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hello from the account route' }] } } })
      },
    })
    h.bindSessionEvent()
    const session = await adapter(t, h, { models: ['deepseek-chat', 'deepseek-reasoner'] }).open(input, sink)
    const output = await session.deliver(turnInput, new AbortController().signal)
    assert.deepEqual(h.agent.selections, [{ provider: 'deepseek-account', model: 'deepseek-chat' }], 'one selection, pinned on the session for later turns')
    assert.equal(h.agent.followups.length, 2, 'the same body is delivered again')
    assert.equal(output.text, 'hello from the account route')
  })

  it('no model on the signed-in route: a config error that names the real cause (retrying cannot help)', async (t) => {
    const h = harness({ onFollowup: (_agent, listeners) => { listeners.get('agent/error')?.({ error: Object.assign(new Error(MISSING), { code: 'MISSING_CREDENTIAL' }) }) } })
    const session = await adapter(t, h, { models: [] }).open(input, sink)
    await assert.rejects(session.deliver(turnInput, new AbortController().signal), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && !error.retryable && /no API key/.test(error.message))
    assert.deepEqual(h.agent.selections, [], 'nothing is selected when the route lists no model')
  })

  it('the fallback is off: the missing key is reported even when the signed-in route has models', async (t) => {
    const h = harness({ onFollowup: (_agent, listeners) => { listeners.get('agent/error')?.({ error: Object.assign(new Error(MISSING), { code: 'MISSING_CREDENTIAL' }) }) } })
    const session = await adapter(t, h, { accountFallback: false, models: ['deepseek-chat'] }).open(input, sink)
    await assert.rejects(session.deliver(turnInput, new AbortController().signal), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config')
    assert.equal(h.agent.followups.length, 1)
  })

  it('a turn that ends without a reply and without a reported error stays the protocol error', async (t) => {
    const h = harness({ onFollowup: () => undefined })
    const session = await adapter(t, h, { models: ['deepseek-chat'] }).open(input, sink)
    await assert.rejects(session.deliver(turnInput, new AbortController().signal), (error: unknown) => error instanceof BackendOpenError && error.kind === 'protocol')
  })

  it('no recorded default model: the signed-in route\'s first model is selected and the turn is delivered again', async (t) => {
    const NO_MODEL = 'agent "bot-rooms-bot_1-x" has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection'
    const h = harness({
      onFollowup: (_agent, listeners, sessionEvent, turn) => {
        if (turn === 1) { listeners.get('agent/error')?.({ error: new Error(NO_MODEL) }); return }
        sessionEvent({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'picked a route' }] } } })
      },
    })
    h.bindSessionEvent()
    const session = await adapter(t, h, { models: ['deepseek-chat'] }).open(input, sink)
    const output = await session.deliver(turnInput, new AbortController().signal)
    assert.deepEqual(h.agent.selections, [{ provider: 'deepseek-account', model: 'deepseek-chat' }])
    assert.equal(output.text, 'picked a route')
  })

  it('no recorded default model and nothing to pick: a config error that says so', async (t) => {
    const h = harness({ onFollowup: (_agent, listeners) => { listeners.get('agent/error')?.({ error: new Error('agent "x" has no provider/model: set AgentOptions.provider and AgentOptions.model') }) } })
    const session = await adapter(t, h, { models: [] }).open(input, sink)
    await assert.rejects(session.deliver(turnInput, new AbortController().signal), (error: unknown) => error instanceof BackendOpenError && error.kind === 'config' && /no provider\/model/.test(error.message))
  })

  it('composes the host\'s default agent preset before the bot tools, like a host chat session', async (t) => {
    const calls: string[] = []
    const h = harness({ onFollowup: () => undefined })
    const bindings: string[] = []
    h.services['agentPresets'] = {
      resolve: async (id?: string) => { calls.push(`resolve:${String(id)}`); return { id: 'preset-default' } },
      mount: async (agentCtx: unknown, id?: string) => { calls.push(`mount:${String(id)}:${agentCtx === h.agentCtx}`) },
    }
    const created = createDshAgentBackend({
      ctx: h.ctx, readSoul: async () => 'You are Ada.', readMemory: async () => '', log: () => undefined,
      registrar: { register: (_scope, botId) => { bindings.push(`tools:${botId}`) } },
    })
    t.after(async () => { await (created as { dispose(): Promise<void> }).dispose() })
    await created.open(input, sink)
    assert.deepEqual(calls, ['resolve:undefined', 'mount:preset-default:true'])
    assert.deepEqual(bindings, ['tools:bot_1'], 'the bot tools register after the preset joined the scope')
    // `preset: false` leaves the agent on this plugin's own tools.
    calls.length = 0
    const bare = createDshAgentBackend({ ctx: h.ctx, readSoul: async () => '', readMemory: async () => '', preset: false })
    t.after(async () => { await (bare as { dispose(): Promise<void> }).dispose() })
    await bare.open({ ...input, bot: { ...bot, id: 'bot_2' } }, sink)
    assert.deepEqual(calls, [])
  })

  it('isMissingCredential reads the code or the provider route message', () => {
    assert.equal(isMissingCredential({ message: 'x', code: 'MISSING_CREDENTIAL' }), true)
    assert.equal(isMissingCredential({ message: MISSING, code: '' }), true)
    assert.equal(isMissingCredential({ message: 'provider returned 503', code: 'PROVIDER_ERROR' }), false)
    assert.equal(needsRoutePick({ message: 'agent "x" has no provider/model', code: '' }), true)
    assert.equal(needsRoutePick({ message: 'provider returned 503', code: 'PROVIDER_ERROR' }), false)
  })
})
