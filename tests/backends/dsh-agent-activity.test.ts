/**
 * dsh-agent backend, design 008 S4 (K9): a bot turn's `session/event` stream raises the turn's activity signals —
 * `tool/call` opens a line with the parsed `arguments`' recognisable field, `tool/result` closes it by `callId`
 * (failed on `error` or `isError`), anything else is a heartbeat. The event hook pattern is the one of
 * `dsh-agent-credential-fallback.test.ts`: the root `session/event` listener is fired by hand.
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import type { BackendSink, TurnActivityEvent } from '../../host/ports.ts'
import { createDshAgentBackend } from '../../host/backends/dsh-agent/index.ts'
import { activityEventsOf } from '../../host/backends/dsh-agent/activity.ts'
import type { Bot } from '../../shared/domain/types.ts'

interface FakeAgent {
  readonly session: { readonly id: string }
  followup(): void
  whenIdle(): Promise<void>
  cancel(): void
  inject(): void
  readonly model: { select(): void }
}

interface Sink extends BackendSink {
  readonly activity: TurnActivityEvent[]
}

/** A turn sink that records its activity, or hands `onActivity` over to the caller (a throwing sink). */
function makeSink(onActivity?: (event: TurnActivityEvent) => void): Sink {
  const activity: TurnActivityEvent[] = []
  return {
    activity,
    onStatus: () => undefined,
    onApproval: async () => 'unavailable' as const,
    onProgress: async () => undefined,
    onActivity: onActivity ?? ((event) => { activity.push(event) }),
  } as Sink
}

/** The agent scope as the adapter's `setup` sees it; the root `session/event` listener is fired through `emit`. */
function harness(onFollowup: (emit: (event: unknown, sessionId?: string) => void) => void) {
  const rootListeners = new Map<string, (...args: unknown[]) => unknown>()
  const agent: FakeAgent = {
    session: { id: 'bot-rooms-bot_1-session' }, model: { select: () => undefined },
    followup: () => { onFollowup((event, sessionId = agent.session.id) => { rootListeners.get('session/event')?.({ id: sessionId }, event) }) },
    whenIdle: () => new Promise<void>((resolve) => { setTimeout(resolve, 0) }),
    cancel: () => undefined,
    inject: () => undefined,
  }
  const agentCtx = {
    systemPrompt: { section: () => undefined, getSectionOrder: (anchor: string) => `after:${anchor}` },
    on: () => () => undefined,
  }
  const registry = {
    async create(create: { setup?: (ctx: typeof agentCtx, agent: FakeAgent) => void }) { create.setup?.(agentCtx, agent); return { agent, async dispose() { undefined } } },
    async resume(): Promise<never> { throw new Error('not used') },
  }
  const ctx = {
    on: (name: string, listener: (...args: unknown[]) => unknown) => { rootListeners.set(name, listener); return () => undefined },
    get: (name: string) => ({ agents: registry })[name] as unknown,
  } as never
  return { ctx }
}

const bot: Bot = {
  id: 'bot_1', name: 'Ada', avatarColor: '#000000', homeDir: '/home/ada', workingDirs: ['/repos/alpha'], agent: { kind: 'dsh-agent' }, paused: false,
}
const input = { bot, cwd: '/repos/alpha' }
const turnInput = { operationId: 'turn:p_1:bot_1', trigger: { kind: 'post' as const, postId: 'p_1', roomId: 'room_1' }, body: '@Ada hello', catchUp: '' }

const CALL = { type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-1', name: 'Read', arguments: '{"file_path":"/a/b.ts"}' } }
const RESULT = (toolCallId: string, extra: Record<string, unknown> = {}, error?: Record<string, unknown>) => ({ type: 'tool/result', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId, ...extra }, ...(error === undefined ? {} : { error }) } })
const REPLY = { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'hello from the loop' }] } } }

describe('dsh-agent · design 008 S4: session events raise the turn\'s activity', () => {
  it('tool/call opens a line with the parsed arguments\' detail, tool/result closes it (failed on isError or error), other events are heartbeats, the reply text is still read', async (t: TestContext) => {
    const h = harness((emit) => {
      emit(REPLY)
      emit(CALL)
      emit(RESULT('call-1'))
      emit({ type: 'tool/call', data: { turn: 1, step: 2, callId: 'call-2', name: 'Bash', arguments: '{"command":"pnpm typecheck"}' } })
      emit(RESULT('call-2', { isError: true }))
      emit({ type: 'tool/call', data: { turn: 1, step: 3, callId: 'call-3', name: 'Bash', arguments: 'not json at all' } })
      emit(RESULT('call-3', {}, { name: 'ExitError', code: 'EXIT_1', reason: 'exit 1' }))
      emit({ type: 'request/header', data: { header: {}, reason: 'turn-start' } })
    })
    const backend = createDshAgentBackend({ ctx: h.ctx, readSoul: async () => 'You are Ada.', readMemory: async () => '', preset: false })
    t.after(async () => { await (backend as { dispose(): Promise<void> }).dispose() })
    const sink = makeSink()
    const session = await backend.open(input, sink)
    const output = await session.deliver(turnInput, new AbortController().signal)
    assert.equal(output.text, 'hello from the loop', 'the activity mapping does not disturb the reply')
    assert.deepEqual(sink.activity, [
      { type: 'heartbeat' },
      { type: 'tool-start', callId: 'call-1', name: 'Read', detail: '/a/b.ts' },
      { type: 'tool-end', callId: 'call-1', outcome: 'done' },
      { type: 'tool-start', callId: 'call-2', name: 'Bash', detail: 'pnpm typecheck' },
      { type: 'tool-end', callId: 'call-2', outcome: 'failed' },
      // Unparsable arguments leave the name only (design 008 K9: a parse failure costs the detail, nothing else).
      { type: 'tool-start', callId: 'call-3', name: 'Bash' },
      { type: 'tool-end', callId: 'call-3', outcome: 'failed' },
      { type: 'heartbeat' },
    ])
  })

  it('an event of another session (a worker, another bot) raises nothing; a sink without onActivity, or one that throws, never fails the turn', async (t: TestContext) => {
    const logs: string[] = []
    const h = harness((emit) => {
      emit(CALL, 'bot-rooms-worker-disp_1-x')
      emit(CALL)
      emit(REPLY)
    })
    const backend = createDshAgentBackend({ ctx: h.ctx, readSoul: async () => 'You are Ada.', readMemory: async () => '', preset: false, log: (event) => { logs.push(event) } })
    t.after(async () => { await (backend as { dispose(): Promise<void> }).dispose() })
    const bare = await backend.open(input, { onStatus: () => undefined, onApproval: async () => 'unavailable', onProgress: async () => undefined })
    assert.equal((await bare.deliver(turnInput, new AbortController().signal)).text, 'hello from the loop')
    assert.deepEqual(logs, [], 'a sink without onActivity is simply not asked')
    const throwing = makeSink(() => { throw new Error('sink exploded') })
    const session = await backend.open(input, throwing)
    assert.equal((await session.deliver(turnInput, new AbortController().signal)).text, 'hello from the loop', 'the turn still settles on its reply')
    // One per signal of this session (the call and the reply): the worker-session event at the start reached no sink (it matches no live turn).
    assert.equal(logs.filter((event) => event === 'backend.activitySinkFailed').length, 2, `a throwing sink is logged per signal, never propagated: ${JSON.stringify(logs)}`)
    assert.deepEqual(throwing.activity, [])
  })

  it('the pure mapping is exported for the ring tests', () => {
    assert.deepEqual(activityEventsOf(CALL as never), [{ type: 'tool-start', callId: 'call-1', name: 'Read', detail: '/a/b.ts' }])
    assert.deepEqual(activityEventsOf(RESULT('c', { isError: true }) as never), [{ type: 'tool-end', callId: 'c', outcome: 'failed' }])
    assert.deepEqual(activityEventsOf(RESULT('c', {}, { name: 'E', code: 'E' }) as never), [{ type: 'tool-end', callId: 'c', outcome: 'failed' }])
    assert.deepEqual(activityEventsOf(RESULT('c') as never), [{ type: 'tool-end', callId: 'c', outcome: 'done' }])
    assert.deepEqual(activityEventsOf({ type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [] } } as never), [{ type: 'heartbeat' }])
  })
})
