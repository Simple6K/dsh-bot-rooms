/**
 * dsh-agent backend, design 011 S3 (the dsh-agent column): `canFork` is the trunk's `turnBoundaryOf` verdict (L21: no completed turn →
 * false, nothing is created); a fork is `registry.create` with `meta.parentSession` / `isSeeded`, `inheritedEventCount = boundary + 1` and
 * the real `buildForkSeed` output over the trunk's log up to its latest completed turn (never the one in progress), and NO `parentSource`;
 * the fork's id is never reported (N4), its reply lands on its own turn, its agent is disposed when the turn ends or when it is cancelled
 * before one (L9), and `disposeRoom` ends it with its trunk (L8).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createDshAgentBackend } from '../../host/backends/dsh-agent/index.ts'
import { completedBoundaryOf } from '../../host/backends/dsh-agent/fork.ts'
import { BackendOpenError, TurnCancelled, type BackendSink } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'

/** One fake `AgentHandle`: its agent goes idle once cancelled, like a cancelled loop converges; its session reads a fixed log. */
interface FakeHandle {
  readonly agent: {
    readonly session: { readonly id: string; readEvents(): Promise<readonly SessionEvent[]> }
    readonly followups: unknown[]
    readonly cancels: unknown[]
    followup(message: unknown): void
    whenIdle(): Promise<void>
    cancel(cause: unknown): void
    inject(): void
    readonly model: { select(): void }
  }
  disposed: number
  dispose(): Promise<void>
}

/** A committed log shaped like the agent loop writes it (`agent-loop/src/agent.ts:324`): one finished turn, the next prompt, an open turn. */
const event = (seq: number, type: string, data: Record<string, unknown>, surfaceOp?: string): SessionEvent => ({ type, seq, time: 0, data, ...(surfaceOp === undefined ? {} : { surfaceOp }) } as unknown as SessionEvent)
const LOG: readonly SessionEvent[] = [
  event(0, 'turn/start', { turn: 1 }),
  event(1, 'step/start', { step: 1 }),
  event(2, 'step/end', { step: 1 }),
  event(3, 'turn/end', { turn: 1, reason: 'end_turn' }),
  event(4, 'user/message', { message: { role: 'user', content: 'the second prompt' } }, 'append'),
  event(5, 'turn/start', { turn: 2 }),
]
const OPEN_SECOND = { openTurnStartSeq: 5, lastStepStartSeq: null, lastStepBoundary: null, lastTurn: 2 }
const IDLE_AFTER_FIRST = { openTurnStartSeq: null, lastStepStartSeq: 1, lastStepBoundary: { kind: 'end', seq: 2 }, lastTurn: 1 }
const FIRST_RUNNING = { openTurnStartSeq: 0, lastStepStartSeq: null, lastStepBoundary: null, lastTurn: 1 }
const NOTHING = { openTurnStartSeq: null, lastStepStartSeq: null, lastStepBoundary: null, lastTurn: 0 }

interface Harness {
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly handles: FakeHandle[]
  readonly creates: Array<Record<string, unknown>>
  readonly boundaries: Map<string, Record<string, unknown>>
  readonly listeners: Map<string, Array<(...args: unknown[]) => unknown>>
  readonly ctx: unknown
  withBoundaryOf: boolean
}

function harness(): Harness {
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const handles: FakeHandle[] = []
  const creates: Array<Record<string, unknown>> = []
  const boundaries = new Map<string, Record<string, unknown>>()
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const agentCtx = {
    systemPrompt: { section: () => undefined, getSectionOrder: (anchor: string) => `after:${anchor}` },
    on: (name: string, listener: (...args: unknown[]) => unknown) => { listeners.set(name, [...(listeners.get(name) ?? []), listener]); return () => undefined },
  }
  const makeHandle = (sessionId: string): FakeHandle => {
    const idle = Promise.withResolvers<void>()
    const handle: FakeHandle = {
      agent: {
        session: { id: sessionId, readEvents: async () => LOG }, followups: [], cancels: [],
        followup: (message) => { handle.agent.followups.push(message) },
        whenIdle: () => idle.promise,
        cancel: (cause) => { handle.agent.cancels.push(cause); idle.resolve() },
        inject: () => undefined,
        model: { select: () => undefined },
      },
      disposed: 0,
      dispose: async () => { handle.disposed += 1 },
    }
    handles.push(handle)
    return handle
  }
  const create = async (options: { sessionId: string; setup?: (ctx: typeof agentCtx, agent: FakeHandle['agent']) => void }) => {
    creates.push(options as unknown as Record<string, unknown>)
    const handle = makeHandle(String(options.sessionId))
    boundaries.set(String(options.sessionId), NOTHING)
    await options.setup?.(agentCtx, handle.agent)
    return handle
  }
  const resume = async (): Promise<never> => { throw new Error('not used') }
  // Two registries over one table: the one that can report turn boundaries, and a host whose cannot (design 011 L2: final refusal).
  const registryWith = {
    turnBoundaryOf: (session: { readonly id: string }) => boundaries.get(session.id) ?? NOTHING,
    create, resume,
  }
  const registryWithout = { create, resume }
  const state: Harness = {
    logs, handles, creates, boundaries, listeners, withBoundaryOf: true,
    ctx: {
      on: (name: string, listener: (...args: unknown[]) => unknown) => { listeners.set(name, [...(listeners.get(name) ?? []), listener]); return () => undefined },
      get: (name: string) => (name === 'agents' ? (state.withBoundaryOf ? registryWith : registryWithout) : undefined) as unknown,
    },
  }
  return state
}

const botOf = (id: string): Bot => ({ id, name: 'Ada', avatarColor: '#000000', homeDir: '/home/ada', workingDirs: ['/repos/alpha'], agent: { kind: 'dsh-agent' }, paused: false })
const sink: BackendSink = { onStatus: () => undefined, onApproval: async () => 'unavailable', onProgress: async () => undefined }
const turnInput = (operationId: string) => ({ operationId, trigger: { kind: 'post' as const, postId: 'p_1', roomId: 'room_1' }, body: '@Ada hello', catchUp: '' })

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}

describe('dsh-agent backend · forks (design 011 S3)', () => {
  it('completedBoundaryOf: the host\'s rule — the last turn/end plus the standalone events before the next turn/start or appended user message; only the log before an open turn', () => {
    assert.equal(completedBoundaryOf(LOG, 5), 3, 'the open second turn is not inherited; the appended prompt after the first turn is not either')
    assert.equal(completedBoundaryOf(LOG, null), 3, 'told nothing is open, the rule still stops before the appended prompt')
    assert.equal(completedBoundaryOf(LOG.slice(0, 4), null), 3, 'idle after one turn: the whole log is the prefix')
    assert.equal(completedBoundaryOf([event(0, 'turn/start', { turn: 1 })], 0), undefined, 'the first turn still running: nothing to fork from')
    assert.equal(completedBoundaryOf([], null), undefined)
  })

  it('forkReady follows turnBoundaryOf (L21): nothing before a turn, false while the first runs, true once it ended; canFork is the registry\'s word — a registry without boundaries never forks', async () => {
    const h = harness()
    const sessions: string[] = []
    const backend = createDshAgentBackend({ ctx: h.ctx as never, readSoul: async () => 'You are Ada.', readMemory: async () => '', knownSession: () => undefined, onSession: (_botId, _roomId, id) => { sessions.push(id) }, log: (event, data) => { h.logs.push({ event, data }) } })
    try {
      await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha' }, sink)
      assert.equal(backend.canFork?.('bot_1', 'room_1'), true, 'the registry reports boundaries: the backend supports forking, whatever the trunk\'s state')
      assert.equal(backend.forkReady?.('bot_1', 'room_1'), false, 'a fresh session has no turn at all')
      const trunkId = h.handles[0]?.agent.session.id ?? ''
      h.boundaries.set(trunkId, FIRST_RUNNING)
      assert.equal(backend.forkReady?.('bot_1', 'room_1'), false, 'the first turn is running: no completed turn to fork from (the host\'s session/fork-unavailable → trunk-busy, not no-fork)')
      h.boundaries.set(trunkId, IDLE_AFTER_FIRST)
      assert.equal(backend.forkReady?.('bot_1', 'room_1'), true)
      h.boundaries.set(trunkId, OPEN_SECOND)
      assert.equal(backend.forkReady?.('bot_1', 'room_1'), true, 'a later turn running: the one before it is the boundary')
      assert.equal(backend.forkReady?.('bot_1', 'room_other'), false)
      assert.equal(backend.forkReady?.('bot_2', 'room_1'), false)
      h.withBoundaryOf = false
      assert.equal(backend.canFork?.('bot_1', 'room_1'), false, 'a registry that cannot report boundaries: never fork')
      assert.equal(backend.forkReady?.('bot_1', 'room_1'), false)
      assert.deepEqual(sessions, [trunkId])
    } finally {
      await backend.dispose()
    }
  })

  it('a fork: registry.create with parentSession / isSeeded / inheritedEventCount = boundary + 1 and the real buildForkSeed over the completed prefix, no parentSource, the trunk cwd; the id is never reported; the reply is the fork turn\'s; the agent is disposed after the turn', async () => {
    const h = harness()
    const sessions: string[] = []
    const backend = createDshAgentBackend({ ctx: h.ctx as never, readSoul: async () => 'You are Ada.', readMemory: async () => '', knownSession: () => undefined, onSession: (_botId, _roomId, id) => { sessions.push(id) }, log: (event, data) => { h.logs.push({ event, data }) } })
    try {
      await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha' }, sink)
      const trunk = h.handles[0] as FakeHandle
      h.boundaries.set(trunk.agent.session.id, OPEN_SECOND)
      const forkSink: BackendSink = { onStatus: () => undefined, onApproval: async () => 'unavailable', onProgress: async () => undefined }
      const fork = await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha', fork: { turnOpId: 'op_fork' } }, forkSink)

      assert.equal(h.creates.length, 2, 'one create for the fork (the first was the trunk\'s)')
      const create = h.creates[1] as { sessionId: string; meta: Record<string, unknown>; inheritedEventCount: number; seed: SessionEvent[]; parentSource?: unknown }
      assert.equal(create.meta.cwd, '/repos/alpha', 'N5: the fork runs on the trunk cwd')
      assert.equal(create.meta.parentSession, trunk.agent.session.id)
      assert.equal(create.meta.isSeeded, true)
      assert.equal(create.inheritedEventCount, 4, 'boundary (seq 3, the first turn/end) + 1')
      assert.equal('parentSource' in create, false, 'no parentSource: the plugin cannot read persistedEventCount (分歧十)')
      assert.match(create.sessionId, /^bot-rooms-fork-bot_1-room_1-/u)
      assert.notEqual(create.sessionId, trunk.agent.session.id)
      // The real `buildForkSeed`: the prefix through the boundary, then the inherited marker — no closers for a balanced prefix.
      assert.deepEqual(create.seed.map((entry) => entry.seq), [0, 1, 2, 3, 4])
      assert.deepEqual(create.seed.slice(0, 4).map((entry) => entry.type), ['turn/start', 'step/start', 'step/end', 'turn/end'])
      assert.equal(create.seed[4]?.type, 'session/end-seed')
      assert.deepEqual(create.seed[4]?.data, { inherited: true })
      assert.deepEqual(sessions, [trunk.agent.session.id], 'N4: the fork id is never reported through onSession')
      assert.ok(h.logs.some((entry) => entry.event === 'backend.fork' && entry.data.turnOpId === 'op_fork' && entry.data.boundary === 3))
      const forkHandle = h.handles[1] as FakeHandle
      assert.equal(forkHandle.disposed, 0, 'the fork agent lives until its turn')

      const running = fork.deliver(turnInput('op_fork'), new AbortController().signal)
      await until(() => forkHandle.agent.followups.length, (count) => count === 1, 'the fork\'s followup')
      // The fork's reply reaches its own turn through the session/event listener: an assistant message of the fork's session.
      for (const listener of h.listeners.get('session/event') ?? []) listener({ id: forkHandle.agent.session.id }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'fork says hi' }] } } })
      forkHandle.agent.cancel({ kind: 'user' })
      assert.deepEqual(await running, { text: 'fork says hi' })
      assert.equal(forkHandle.disposed, 1, 'disposed when its deliver returned')
      assert.equal(trunk.disposed, 0, 'the trunk is untouched')
      assert.deepEqual(await backend.probeReply(botOf('bot_1'), 'op_fork'), { kind: 'text', text: 'fork says hi' })
      assert.equal(trunk.agent.followups.length, 0, 'the trunk was never prompted by the fork')
    } finally {
      await backend.dispose()
    }
  })

  it('L2: a trunk with no completed turn refuses the fork retryably (nothing created); a registry without turnBoundaryOf refuses it for good; L20: another cwd is refused for good', async () => {
    const h = harness()
    const backend = createDshAgentBackend({ ctx: h.ctx as never, readSoul: async () => 'You are Ada.', readMemory: async () => '', log: (event, data) => { h.logs.push({ event, data }) } })
    try {
      await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha' }, sink)
      h.boundaries.set((h.handles[0] as FakeHandle).agent.session.id, FIRST_RUNNING)
      await assert.rejects(backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha', fork: { turnOpId: 'op_fork' } }, sink), (error: unknown) => {
        assert.ok(error instanceof BackendOpenError && error.retryable === true)
        assert.match(error.message, /no completed turn to fork from/u)
        return true
      })
      assert.equal(h.creates.length, 1, 'nothing was created for a refused fork')
      h.withBoundaryOf = false
      await assert.rejects(backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha', fork: { turnOpId: 'op_fork' } }, sink), (error: unknown) => {
        assert.ok(error instanceof BackendOpenError && error.retryable === false)
        assert.match(error.message, /cannot report turn boundaries/u)
        return true
      })
      h.withBoundaryOf = true
      await assert.rejects(backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/beta', fork: { turnOpId: 'op_fork' } }, sink), (error: unknown) => {
        assert.ok(error instanceof BackendOpenError && error.retryable === false)
        assert.match(error.message, /must run on the trunk session's cwd/u)
        return true
      })
      await assert.rejects(backend.open({ bot: botOf('bot_1'), roomId: 'room_none', cwd: '/repos/alpha', fork: { turnOpId: 'op_fork' } }, sink), (error: unknown) => {
        assert.ok(error instanceof BackendOpenError && error.retryable === false)
        assert.match(error.message, /no live agent session in room room_none/u)
        return true
      })
    } finally {
      await backend.dispose()
    }
  })

  it('L9: a fork cancelled before any deliver is disposed at once and a later deliver is cancelled; L8: disposeRoom ends the room\'s fork with its trunk, disposeBot both', async () => {
    const h = harness()
    const backend = createDshAgentBackend({ ctx: h.ctx as never, readSoul: async () => 'You are Ada.', readMemory: async () => '', log: (event, data) => { h.logs.push({ event, data }) } })
    try {
      await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha' }, sink)
      h.boundaries.set((h.handles[0] as FakeHandle).agent.session.id, IDLE_AFTER_FIRST)
      const idleFork = await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha', fork: { turnOpId: 'op_idle' } }, sink)
      await idleFork.cancel('session forgotten')
      assert.equal((h.handles[1] as FakeHandle).disposed, 1, 'the idle fork agent is disposed on cancel')
      assert.equal((h.handles[1] as FakeHandle).agent.cancels.length, 1, 'aborted once, by the close')
      await assert.rejects(idleFork.deliver(turnInput('op_idle'), new AbortController().signal), (error: unknown) => error instanceof TurnCancelled)
      assert.equal((h.handles[1] as FakeHandle).disposed, 1, 'not disposed twice')

      const fork = await backend.open({ bot: botOf('bot_1'), roomId: 'room_1', cwd: '/repos/alpha', fork: { turnOpId: 'op_running' } }, sink)
      const controller = new AbortController()
      const running = fork.deliver(turnInput('op_running'), controller.signal)
      const runningHandle = h.handles[2] as FakeHandle
      await until(() => runningHandle.agent.followups.length, (count) => count === 1, 'the fork\'s followup')
      assert.equal(backend.canFork?.('bot_1', 'room_1'), true, 'the trunk is still there behind its forks')
      // turns' order (design 004 C2 → C3): the delivery is aborted first, then the adapter disposes the room.
      controller.abort('history cleared')
      await backend.disposeRoom!('bot_1', 'room_1')
      await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled)
      assert.equal(runningHandle.disposed, 1, 'the running fork was disposed by the room\'s disposal')
      assert.equal((h.handles[0] as FakeHandle).disposed, 1, 'and so was its trunk')
    } finally {
      await backend.dispose()
    }
  })
})
