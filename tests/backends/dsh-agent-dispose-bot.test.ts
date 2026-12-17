/**
 * dsh-agent backend, design 002 S4 (`bot.remove` step B4): `disposeBot` cancels a deleted bot's
 * workers and disposes its agent handle — `AgentHandle.dispose()` is the capability that "stops the
 * loop, awaits its exit, unregisters the agent, removes its session from the store, and finally
 * unwinds its scoped world" (`@deepseek-ai/dsh-agent` 0.3.0-rc.1 `lib/types/index.d.ts:166-176`).
 * Another bot's agent is untouched, a bot without a live agent is a no-op, a failing dispose is
 * logged and never thrown.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createDshAgentBackend } from '../../host/backends/dsh-agent/index.ts'
import { BackendOpenError, TurnCancelled, type BackendSink, type BotBackendInput } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'

/** One fake `AgentHandle` (`agent` + `dispose()`): its agent only goes idle once cancelled (the way a cancelled loop converges). */
interface FakeHandle {
  readonly agent: {
    readonly session: { readonly id: string }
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

function harness(options: { readonly failDisposeFor?: string } = {}) {
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const handles: FakeHandle[] = []
  const agentCtx = {
    systemPrompt: { section: () => undefined, getSectionOrder: (anchor: string) => `after:${anchor}` },
    on: () => () => undefined,
  }
  const makeHandle = (sessionId: string): FakeHandle => {
    const idle = Promise.withResolvers<void>()
    const handle: FakeHandle = {
      agent: {
        session: { id: sessionId }, followups: [], cancels: [],
        followup: (message) => { handle.agent.followups.push(message) },
        whenIdle: () => idle.promise,
        cancel: (cause) => { handle.agent.cancels.push(cause); idle.resolve() },
        inject: () => undefined,
        model: { select: () => undefined },
      },
      disposed: 0,
      dispose: async () => {
        handle.disposed += 1
        if (options.failDisposeFor !== undefined && sessionId.startsWith(options.failDisposeFor)) throw new Error('the loop refused to go down')
      },
    }
    handles.push(handle)
    return handle
  }
  const registry = {
    async create(create: { sessionId: string; setup?: (ctx: typeof agentCtx, agent: FakeHandle['agent']) => void }) {
      const handle = makeHandle(String(create.sessionId))
      await create.setup?.(agentCtx, handle.agent)
      return handle
    },
    async resume(): Promise<never> { throw new Error('not used') },
  }
  const services: Record<string, unknown> = { agents: registry }
  const ctx = {
    on: () => () => undefined,
    get: (name: string) => services[name] as unknown,
  } as never
  return { logs, handles, ctx }
}

const botOf = (id: string): Bot => ({ id, name: 'Ada', avatarColor: '#000000', homeDir: '/home/ada', workingDirs: ['/repos/alpha'], agent: { kind: 'dsh-agent' }, paused: false })
const inputOf = (id: string): BotBackendInput => ({ bot: botOf(id), cwd: '/repos/alpha' })
const sink: BackendSink = { onStatus: () => undefined, onApproval: async () => 'unavailable', onProgress: async () => undefined }
const turnInput = { operationId: 'turn:p_1:bot_1', trigger: { kind: 'post' as const, postId: 'p_1', roomId: 'room_1' }, body: '@Ada hello', catchUp: '' }

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}

function backendFor(ctx: ReturnType<typeof harness>['ctx'], logs: ReturnType<typeof harness>['logs']) {
  const backend = createDshAgentBackend({ ctx, readSoul: async () => 'You are Ada.', readMemory: async () => '', log: (event, data) => { logs.push({ event, data }) } })
  return { backend, dispose: () => backend.dispose() }
}

describe('dsh-agent backend · disposeBot (design 002 S4)', () => {
  it('cancels the bot\'s workers and disposes its agent handle — once; another bot\'s agent is untouched; the bot is off the table', async () => {
    const h = harness()
    const { backend, dispose } = backendFor(h.ctx, h.logs)
    try {
      const session = await backend.open(inputOf('bot_1'), sink)
      await backend.open(inputOf('bot_2'), sink)
      const workerSink: BackendSink & { readonly statuses: string[] } = {
        statuses: [], onStatus: (state) => { workerSink.statuses.push(state.kind) }, onApproval: async () => 'unavailable', onProgress: async () => undefined,
      }
      await backend.openWorker(inputOf('bot_1'), { worktreePath: '/wt', task: 'fix the bug', dispatchId: 'disp_1', sink: workerSink })
      const [bot, other, worker] = h.handles as [FakeHandle, FakeHandle, FakeHandle]
      // The bot's turn is in flight (awaiting idle) — B3 cancelled the turn's signal first; B4 is what ends the agent.
      const controller = new AbortController()
      const running = session.deliver(turnInput, controller.signal)
      // The turn must be in flight (prompt sent, awaiting idle) before B3 aborts its signal.
      await until(() => bot.agent.followups.length, (count) => count === 1, 'the turn\'s followup')
      controller.abort('bot removed')
      await assert.rejects(running, (error: unknown) => error instanceof TurnCancelled && error.cause === 'bot removed')
      assert.equal(bot.disposed, 0, 'a cancelled turn alone leaves the agent alive')

      await backend.disposeBot('bot_1')
      assert.equal(bot.disposed, 1, 'the bot\'s agent handle is disposed')
      assert.ok(worker.agent.cancels.length >= 1, 'the worker is aborted before its handle goes, so its run converges')
      assert.equal(worker.disposed, 1, 'the bot\'s worker is cancelled and disposes its own handle')
      assert.deepEqual(workerSink.statuses, [], 'a cancelled worker reports nothing')
      assert.equal(other.disposed, 0, 'another bot\'s agent is untouched')
      assert.equal(other.agent.cancels.length, 0)

      await backend.disposeBot('bot_1')
      assert.equal(bot.disposed, 1, 'a second call finds nothing and does not dispose twice')
      assert.equal(h.handles.length, 3, 'nothing was created on the way')
      // Off the table: the next open of that id creates a fresh agent instead of handing over the disposed one.
      await backend.open(inputOf('bot_1'), sink)
      assert.equal(h.handles.length, 4)
      assert.notEqual(h.handles[3], bot)
      await backend.disposeBot('bot_1')
      assert.equal(h.handles[3]?.disposed, 1)
    } finally {
      await dispose()
    }
  })

  it('a bot without a live agent is a no-op, and a failing handle dispose is logged, never thrown', async () => {
    // The session id is `bot-rooms-<botId>-<uuid>`: a prefix names every agent of bot_1.
    const h = harness({ failDisposeFor: 'bot-rooms-bot_1-' })
    const { backend, dispose } = backendFor(h.ctx, h.logs)
    try {
      await backend.disposeBot('bot_unknown')
      assert.equal(h.handles.length, 0)
      const created = h.handles
      await backend.open(inputOf('bot_1'), sink)
      assert.equal(created.length, 1)
      await backend.disposeBot('bot_1')
      assert.equal(created[0]?.disposed, 1, 'the dispose was attempted')
      assert.ok(h.logs.some((entry) => entry.event === 'backend.agentDisposeFailed' && entry.data.botId === 'bot_1' && String(entry.data.reason).includes('refused to go down')))
      assert.equal(h.logs.some((entry) => entry.event === 'backend.disposeBotFailed'), false, 'the failure was contained where it happened')
      // A disposed bot is off the table even when its handle refused: a late event of that session finds no sink.
      await backend.disposeBot('bot_1')
      assert.equal(created[0]?.disposed, 1, 'not attempted twice')
    } finally {
      await dispose()
    }
  })

  it('disposeBot ends an in-flight turn of the bot even when the caller never aborted the signal (the turn then fails visibly, never hangs)', async () => {
    const h = harness()
    const { backend, dispose } = backendFor(h.ctx, h.logs)
    try {
      const session = await backend.open(inputOf('bot_1'), sink)
      const running = session.deliver(turnInput, new AbortController().signal)
      await backend.disposeBot('bot_1')
      await assert.rejects(running, (error: unknown) => error instanceof BackendOpenError && error.kind === 'protocol')
    } finally {
      await dispose()
    }
  })

  it('design 003 N2: one agent per (bot, room) — two rooms are two agents, a second open of a room reuses its agent, and disposeRoom ends that room\'s agent only', async () => {
    const h = harness()
    const known: Array<[string, string | undefined]> = []
    const reported: Array<[string, string | undefined, string]> = []
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const backend = createDshAgentBackend({
      ctx: h.ctx, readSoul: async () => 'You are Ada.', readMemory: async () => '',
      knownSession: (botId, roomId) => { known.push([botId, roomId]); return undefined },
      onSession: (botId, roomId, sessionId) => { reported.push([botId, roomId, sessionId]) },
      log: (event, data) => { logs.push({ event, data }) },
    })
    try {
      const bot = botOf('bot_1')
      await backend.open({ bot, roomId: 'room_a', cwd: '/repos/alpha' }, sink)
      await backend.open({ bot, roomId: 'room_b', cwd: '/repos/beta' }, sink)
      await backend.open({ bot, roomId: 'room_a', cwd: '/repos/alpha' }, sink)
      assert.equal(h.handles.length, 2, 'an agent per room; the second open of room A found its agent')
      assert.deepEqual(known, [['bot_1', 'room_a'], ['bot_1', 'room_b']], 'the stored session is asked for per (bot, room)')
      assert.deepEqual(reported.map(([botId, roomId]) => [botId, roomId]), [['bot_1', 'room_a'], ['bot_1', 'room_b']])
      assert.ok(logs.filter((entry) => entry.event === 'backend.open').every((entry) => typeof entry.data.roomId === 'string'), 'every open names its room in the log')

      await backend.disposeRoom!('bot_1', 'room_a')

      const [a, b] = h.handles as [FakeHandle, FakeHandle]
      assert.equal(a.disposed, 1, 'room A\'s agent is disposed')
      assert.equal(b.disposed, 0, 'room B\'s agent is untouched')
      await backend.disposeRoom!('bot_1', 'room_a')
      assert.equal(a.disposed, 1, 'a second call finds nothing')
      // Room A is off the table: its next open creates a fresh agent; room B still has its own.
      await backend.open({ bot, roomId: 'room_a', cwd: '/repos/alpha' }, sink)
      await backend.open({ bot, roomId: 'room_b', cwd: '/repos/beta' }, sink)
      assert.equal(h.handles.length, 3, 'only room A was re-created')
      await backend.disposeBot('bot_1')
      assert.equal(h.handles[1]?.disposed, 1, 'disposeBot still ends every room of the bot')
      assert.equal(h.handles[2]?.disposed, 1)
    } finally {
      await backend.dispose()
    }
  })
})
