/**
 * `BotBackend` adapter for dsh's own agent loop (design 3.5 column `dsh-agent`, ADR-4 / ADR-7, Q6).
 * One agent per bot per room (design 003 N2): `ctx.agents.create` / `resume` (`packages/core/agent/src/index.ts:455,474`),
 * persona as an agent-scoped `systemPrompt.section` (`packages/preset/persona/src/index.ts:55`),
 * memory injected before a turn (`agent.inject`, `runtime-types.ts:271`), delivery through
 * `agent.followup` (`runtime-types.ts:252`) + `whenIdle`, reply read from `session/event`
 * `assistant/message`, the turn's activity signals from the same events (design 008, `./activity.ts`),
 * approvals from the scoped `approval/request` waterfall
 * (`docs/subsystems/approval.md:152-165`), cancel through `agent.cancel` (`runtime-types.ts:213`).
 * The `bot-rooms_*` tools reach the scope through the `ToolRegistrar` port: `setup` hands the agent's
 * session id and, for a worker session, its dispatch id over as the binding (`host/tools`, T1-4).
 * The home `skills/` reach the same scope through the `SkillMount` port (`backends/skills-home`).
 *
 * Workers (S6, `./worker.ts`): `openWorker` starts one independent agent per dispatch on the worktree cwd with the
 * worker preamble as its persona section and the worker tools registered under
 * `workerDispatchId` (ADR-13 dsh-agent column); the task is the first `followup`. The worker reports
 * through `bot-rooms_worker_done`; when its run ends — idle without a report, a crash, or the
 * `LIMITS.workerRunMaxMs` budget — the sink's `onStatus` tells `host/dispatch` (F14 / F12) and the
 * agent is disposed. Design 010 R2: a follow-up round may resume the previous round's worker session by id
 * (`registry.resume`, as the turn path does) and falls back to a fresh agent when it cannot.
 *
 * Forks (design 011, `./fork.ts`): `open({ fork })` creates a seeded child agent of the trunk's session — the trunk's event prefix up
 * to its latest completed turn as `seed`, no `parentSource` — that serves one turn under `${sessionKey}\u0000<turnOpId>` in the same
 * `live` table and is disposed when the turn ends; `canFork` is the trunk's `turnBoundaryOf` verdict (L21).
 *
 * Design 002 S4: `disposeBot` is the one place a bot's own agent scope ends — a deleted bot's workers
 * are cancelled and its agent handle disposed (`AgentHandle.dispose`, `lib/types/index.d.ts:166-176`).
 */
import { TASK_ITEMS_RULE } from '../itemRule.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { AgentCancelCause, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '../../../shared/protocol/enums.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BotBackend, type BotBackendInput, type DisposableBackend, type ProbeReply, type SessionRecorder, type SkillMount,
  type ToolRegistrar, type TurnInput, type TurnOutput,
} from '../../ports.ts'
import { sessionKey } from '../session-key.ts'
import { activityEventsOf, reportActivity } from './activity.ts'
import type { AgentFailure, AgentRegistryLike, EventSource } from './shared.ts'
import { hasCompletedTurn, needsRoutePick, type SessionDataRegistryLike } from './shared.ts'
import { openForkAgent } from './fork.ts'
import { openWorkerAgent, type WorkerEntry } from './worker.ts'

// Re-exported for the tests that read them here: the route-failure classification and the worker preamble.
export { isMissingCredential, isNoModelSelection, needsRoutePick } from './shared.ts'
export { workerPreamble } from './worker.ts'

export interface DshAgentBackendOptions {
  readonly itemsAutoCreate?: boolean | undefined
  readonly ctx: Context
  /** SOUL.md of the bot (persona section text). */
  readonly readSoul: (botId: string) => Promise<string>
  /** MEMORY.md of the bot, injected before a turn when it changed since the last one. */
  readonly readMemory: (botId: string) => Promise<string>
  /** Session ids of earlier runs per (bot, room) (`backends` table, weak); resume is attempted before create. */
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly registrar?: ToolRegistrar | undefined
  /** Mounts the bot home `skills/` provider into the agent scope (`backends/skills-home`). */
  readonly skills?: SkillMount | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
  readonly workerRunMaxMs?: number | undefined
  /** How long a worker's cancel waits for the agent's dispose (default `LIMITS.workerRetireWaitMs`); past it the caller goes on and the log says so. */
  readonly workerCancelWaitMs?: number | undefined
  /**
   * When the bot's default model route has no credential (the host is signed in but stores no API
   * key), the turn is retried once on this signed-in route's first model. `false` disables it.
   */
  readonly accountFallback?: false | { readonly provider: string } | undefined
  /** Model listing of a route; defaults to `ctx.get('llm')?.listModels(provider)`. */
  readonly listModels?: ((provider: string) => Promise<readonly { readonly id: string }[]>) | undefined
  /**
   * Agent preset the bot's agents compose (the host's default when omitted), which is where the
   * shell / file tools come from; `false` leaves the agent on this plugin's own tools only.
   */
  readonly preset?: false | { readonly id?: string } | undefined
}

/** `ctx.agentPresets` as a host chat session uses it (`packages/api/session-controller/src/agent.ts:264-274`). */
interface PresetRegistryLike {
  resolve(id?: string): Promise<{ readonly id: string }>
  mount(agentCtx: unknown, id?: string): Promise<unknown>
}

/** The signed-in route `llm-deepseek-account` registers (`packages/llm/llm-deepseek-account/src/index.ts:18`). */
export const DEFAULT_ACCOUNT_ROUTE = 'deepseek-account'

/** Exported for `./fork.ts` (design 011): a fork is a Live of the same shape under its own key, `${sessionKey}\u0000${turnOpId}`. */
export interface Live {
  readonly botId: string
  readonly handle: AgentHandle
  /** The directory the agent was created on (design 003 F3): a session cannot change it in place. */
  readonly cwd: string | undefined
  sink: BackendSink
  /** operationId of the turn being delivered; approvals raised meanwhile belong to it. */
  turnOpId: string
  output: string
  lastMemory: string
  lastError?: AgentFailure | undefined
  /** Design 011: a fork's own end with a cancel reason (it disposes its agent when its turn ends); `disposeSession` defers to it so the agent goes exactly once. */
  close?: ((reason: string) => Promise<void>) | undefined
}

/** `AgentSetup`(agentCtx, agent) — packages/core/agent/src/index.ts:55-58 — as the structural shape the scope composer takes; exported for `./fork.ts`. */
export type AgentSetupLike = (agentCtx: Context, agent: { readonly session: { readonly id: string } }) => Promise<void>

/** `assistant/message` text blocks joined (`loader-smoke/src/agent-turn.ts:31-34`). */
function assistantText(event: SessionEvent): string | undefined {
  if (event.type !== 'assistant/message') return undefined
  const blocks = event.data.message.content.filter((block) => block.type === 'text')
  return blocks.length === 0 ? undefined : blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

interface SessionLike {
  readonly id: string
}

interface ApprovalRequestLike {
  readonly toolName: string
  readonly callId?: string | undefined
  readonly reason?: string | undefined
}

/** The adapter: the port, the unload disposer and the per-bot disposer of design 002 S4 (`bot.remove`). */
export interface DshAgentBackend extends BotBackend, DisposableBackend {
  /**
   * The bot's agent handle is disposed — `AgentHandle.dispose()` "stops the loop, awaits its exit,
   * unregisters the agent, removes its session from the store, and finally unwinds its scoped world"
   * (`@deepseek-ai/dsh-agent` 0.3.0-rc.1 `lib/types/index.d.ts:166-176`) — and its workers are
   * cancelled (each disposes its own handle). A bot without a live agent is a no-op; never throws.
   */
  disposeBot(botId: string): Promise<void>
}

export function createDshAgentBackend(options: DshAgentBackendOptions): DshAgentBackend {
  const { ctx } = options
  const log = options.log ?? (() => undefined)
  const live = new Map<string, Live>()
  const outputs = new Map<string, string>()
  /** Live workers by dispatch id; `botId` is what `disposeBot` finds a bot's workers by. */
  const workers = new Map<string, WorkerEntry>()
  const workerRunMaxMs = options.workerRunMaxMs ?? LIMITS.workerRunMaxMs
  const workerCancelWaitMs = options.workerCancelWaitMs ?? LIMITS.workerRetireWaitMs

  // `session/event`(session, event) — packages/core/session/src/index.ts:75
  ;(ctx as unknown as EventSource).on('session/event', (session: SessionLike, event: SessionEvent) => {
    for (const state of live.values()) {
      if (state.handle.agent.session.id !== session.id) continue
      // Design 008 K9: only turn sessions are in `live` (a worker never is), so a worker sink sees no activity (F13).
      for (const signal of activityEventsOf(event)) reportActivity(state.sink, signal, log, state.botId)
      const text = assistantText(event)
      if (text !== undefined) {
        state.output = text
        // Bounded: only the newest `globalPendingTurnsMax` replies stay readable for F18's startup probe.
        if (outputs.size >= LIMITS.globalPendingTurnsMax) outputs.delete(outputs.keys().next().value as string)
        outputs.set(state.turnOpId, text)
      }
    }
  })

  const agentRegistry = (): AgentRegistryLike => {
    const registry = ctx.get('agents') as AgentRegistryLike | undefined
    if (registry === undefined) throw new BackendOpenError('no-factory', false, 'ctx.agents is not available (load an agent-loop plugin)')
    return registry
  }
  /** dsh 0.4: the fork's seeded child is stored by `ctx.sessionData` before the agent starts on it (`./fork.ts`). */
  const sessionDataRegistry = (): SessionDataRegistryLike => {
    const service = ctx.get('sessionData') as SessionDataRegistryLike | undefined
    if (service === undefined) throw new BackendOpenError('no-factory', false, 'ctx.sessionData is not available (load a session-data plugin)')
    return service
  }

  /**
   * The composition of one agent scope — the trunk's and a fork's (design 011: the same `setup` closure, so the fork gets the preset,
   * the persona, the approval waterfall and the tools exactly as the trunk did). The listeners run inside the agent scope, which exists
   * before the state does: they read it through the slot `setState` fills once the handle exists.
   */
  const scopeOf = (botId: string, roomId: string | undefined, soul: string): { readonly setup: AgentSetupLike; setState(state: Live): void } => {
    let stateRef: Live | undefined
    const setup = async (agentCtx: Context, agent: { readonly session: { readonly id: string } }): Promise<void> => {
      // The composition a host chat session gets: the preset's plugin tree (shell, file, …) joins the
      // agent scope first, so the bot works with the host's tools and not only `bot-rooms_*`.
      await mountPreset(agentCtx)
      // ADR-7: persona is a prompt section (no model preset); memory only returns through the tool.
      agentCtx.systemPrompt.section({
        name: `bot-rooms:persona:${botId}`,
        order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: `${soul}\n\nYour persistent memory lives in MEMORY.md in your home directory; write it only through the bot-rooms memory tool.`,
      })
      if (options.itemsAutoCreate !== false) agentCtx.systemPrompt.section({
        name: `bot-rooms:task-items:${botId}`,
        order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: TASK_ITEMS_RULE,
      })
      // `approval/request`(req, next) waterfall — docs/subsystems/approval.md:152-165
      ;(agentCtx as unknown as EventSource).on('approval/request', async (req: ApprovalRequestLike, next: () => Promise<ApprovalOutcome>) => {
        if (options.isAllowed?.(botId, req.toolName) === true) return 'allowed-once' as ApprovalOutcome
        const state = stateRef
        if (state === undefined) return next()
        return await state.sink.onApproval({
          callId: req.callId ?? '', toolName: req.toolName, ...(req.reason === undefined ? {} : { reason: req.reason }), turnOpId: state.turnOpId,
        }) as ApprovalOutcome
      })
      try {
        // `AgentSetup`(agentCtx, agent) — packages/core/agent/src/index.ts:55-58. The session id comes
        // from the backend's own binding, so a tool never trusts an argument for identity.
        options.registrar?.register(agentCtx as unknown as object, botId, { sessionId: agent.session.id, workerDispatchId: undefined, roomId, turnOpIdOf: () => stateRef?.turnOpId })
      } catch (error) {
        // R4 / 3.4 ToolRegistrar: a failing registration is a warning; the turn still runs (F1 shows the gap).
        log('tools.registerFailed', { botId, reason: String(error) })
      }
      // 3.5 skills row: the home `skills/` join this agent's layer; a missing skill service only logs.
      options.skills?.attach(agentCtx as unknown as object, botId)
      // `agent/error`(error) is agent-scoped (`packages/core/agent-loop/src/agent.ts:267`): the loop's
      // own failure, which a turn without a reply would otherwise hide behind a generic message.
      ;(agentCtx as unknown as EventSource).on('agent/error', (payload: { error?: unknown } | undefined) => {
        const state = stateRef
        if (state === undefined) return
        const error = payload?.error
        const code = typeof (error as { code?: unknown } | undefined)?.code === 'string' ? (error as { code: string }).code : ''
        state.lastError = { message: error instanceof Error ? error.message : String(error ?? 'the agent reported an error'), code }
      })
    }
    return { setup, setState: (state) => { stateRef = state } }
  }

  /**
   * One turn of a turn session (the trunk's and a fork's): the memory update, the prompt, the idle wait, the signed-in route
   * fallback and the reply — the fork's `deliver` (design 011, `./fork.ts`) runs the same code and only adds its own disposal.
   */
  async function runTurn(state: Live, sink: BackendSink, botId: string, turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
    const memory = await options.readMemory(botId)
    if (memory.length > 0 && memory !== state.lastMemory) {
      state.handle.agent.inject(createUserMessage({ content: [{ type: 'text', text: `Memory update since your last turn:\n${memory}` }], source: { kind: 'user' } }))
      state.lastMemory = memory
    }
    state.sink = sink
    state.turnOpId = turn.operationId
    state.output = ''
    state.lastError = undefined
    const cancel = (): void => { state.handle.agent.cancel({ kind: 'user' } as AgentCancelCause) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const prompt = (): void => {
        state.handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: turn.body }], source: { kind: 'user' } }))
      }
      prompt()
      await state.handle.agent.whenIdle()
      if (signal.aborted) throw new TurnCancelled(String(signal.reason))
      if (state.output.length === 0 && state.lastError !== undefined && needsRoutePick(state.lastError)) {
        // The default route has no API key, or the host recorded no default: one retry on the
        // signed-in route. The plugin never
        // reads the credential; it only picks a route that lists models (`agent.model.select`,
        // `runtime-types.ts:71`). A route with none leaves the failure as it is.
        const picked = await accountModel()
        if (picked !== undefined) {
          state.lastError = undefined
          state.handle.agent.model.select(picked)
          log('backend.accountRouteFallback', { botId, provider: picked.provider, model: picked.model })
          prompt()
          await state.handle.agent.whenIdle()
          if (signal.aborted) throw new TurnCancelled(String(signal.reason))
        }
      }
      if (state.output.length === 0) {
        // Assigned from the agent scope's listener, which control flow cannot see.
        const failure = state.lastError as AgentFailure | undefined
        if (failure === undefined) throw new BackendOpenError('protocol', false, 'the agent finished its turn without a text reply')
        if (needsRoutePick(failure)) throw new BackendOpenError('config', false, failure.message)
        throw new TurnFailed(failure.message)
      }
      return { text: state.output }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  /**
   * Design 003 N2: one agent per bot per room. The room comes from the input; a worker's input (no room)
   * never reaches here.
   */
  async function openSession(botId: string, input: BotBackendInput, sink: BackendSink): Promise<Live> {
    const key = sessionKey(botId, input.roomId)
    const existing = live.get(key)
    // Design 003 F3: `registry.resume` takes no cwd (the stored session keeps its own), so a session whose
    // directory changed restarts as a fresh agent — its context is lost once, its directory is right.
    let restarted = false
    if (existing !== undefined) {
      if (existing.cwd === input.cwd) return existing
      log('backend.reopenCwd', { botId, roomId: input.roomId })
      restarted = true
      await disposeSession(key, botId, 'working directory changed')
    }
    const roomId = input.roomId
    const registry = agentRegistry()
    const soul = await options.readSoul(botId)
    const memory = await options.readMemory(botId)
    const scope = scopeOf(botId, roomId, soul)

    const meta = input.cwd === undefined ? {} : { cwd: input.cwd }
    const known = restarted ? undefined : options.knownSession?.(botId, roomId)
    let handle: AgentHandle
    try {
      handle = known === undefined
        ? await registry.create({ sessionId: brandString<SessionId>(`bot-rooms-${botId}-${roomId ?? 'noroom'}-${randomUUID()}`), meta, setup: scope.setup })
        : await registry.resume({ resumeSessionId: brandString<SessionId>(known), setup: scope.setup })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new BackendOpenError(/factory/iu.test(message) ? 'no-factory' : 'config', false, message)
    }
    if (known === undefined || handle.agent.session.id !== known) {
      // Design 011 L13: with a worktree prepared, the host writes id + path in one update and this open waits for it — a session
      // must never run on in a worktree the row does not know, so a failed write disposes the agent just created and fails the open
      // (turns then reopens once on the room directory). Without a worktree the report is fire-and-forget, as before.
      try {
        await options.onSession?.(botId, roomId, handle.agent.session.id)
      } catch (error) {
        await handle.dispose().catch((disposeError: unknown) => { log('backend.agentDisposeFailed', { botId, reason: String(disposeError) }) })
        throw new BackendOpenError('config', false, `the session could not be recorded: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const state: Live = { botId, handle, cwd: input.cwd, sink, turnOpId: '', output: '', lastMemory: memory }
    scope.setState(state)
    live.set(key, state)
    return state
  }

  /** Ends one agent session (design 003 `disposeRoom`, and `disposeBot` per room): off the table first, aborted, then disposed. Never throws. */
  async function disposeSession(key: string, botId: string, reason: string): Promise<void> {
    try {
      const state = live.get(key)
      if (state === undefined) return
      // Off the table first: a late event or approval of that session then finds no sink and falls through.
      live.delete(key)
      // Design 011: a fork ends its own agent (its turn's exit or this call, whichever comes first — exactly once either way).
      if (state.close !== undefined) {
        await state.close(reason)
        return
      }
      try {
        // Aborted first, so a deliver awaiting `whenIdle` converges (it reports its own cancelled signal).
        state.handle.agent.cancel({ kind: 'user', reason } as unknown as AgentCancelCause)
      } catch (error) {
        log('backend.cancelFailed', { botId, reason: String(error) })
      }
      await state.handle.dispose().catch((error: unknown) => { log('backend.agentDisposeFailed', { botId, reason: String(error) }) })
    } catch (error) {
      log('backend.disposeBotFailed', { botId, reason: String(error) })
    }
  }

  const mountPreset = async (agentCtx: Context): Promise<string | undefined> => {
    if (options.preset === false) return undefined
    const presets = ctx.get('agentPresets') as PresetRegistryLike | undefined
    if (presets === undefined) return undefined
    const id = (await presets.resolve(options.preset?.id)).id
    await presets.mount(agentCtx, id)
    return id
  }
  const modelsOf = options.listModels ?? (async (provider: string) => {
    const llm = ctx.get('llm') as { listModels(provider: string): Promise<{ readonly id: string }[]> } | undefined
    return llm === undefined ? [] : await llm.listModels(provider)
  })
  /** The signed-in route's first model, or undefined when that route lists none. */
  const accountModel = async (): Promise<{ readonly provider: string; readonly model: string } | undefined> => {
    const route = options.accountFallback === undefined ? { provider: DEFAULT_ACCOUNT_ROUTE } : options.accountFallback
    if (route === false) return undefined
    const models = await modelsOf(route.provider).catch(() => [] as readonly { readonly id: string }[])
    const first = models[0]
    return first === undefined ? undefined : { provider: route.provider, model: first.id }
  }

  return {
    async open(input, sink) {
      const botId = input.bot.id
      // Design 011 §4.2 ③ / F7: a fork is a seeded child agent of the trunk's session, built and refused here (`./fork.ts`) — never a
      // second trunk, so the 003 N2 table is not consulted for it beyond finding the trunk.
      if (input.fork !== undefined) {
        const trunk = live.get(sessionKey(botId, input.roomId))
        if (trunk === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no live agent session in room ${input.roomId ?? '(none)'} to fork`)
        // L20: a fork runs on the trunk's cwd (N5) — the seed is the trunk's transcript, the directory belongs to it.
        if (input.cwd !== undefined && input.cwd !== trunk.cwd) throw new BackendOpenError('config', false, `a fork of bot ${botId} must run on the trunk session's cwd ${String(trunk.cwd)}, not ${input.cwd}`)
        return await openForkAgent({ registry: agentRegistry, sessionData: sessionDataRegistry, live, scopeOf, runTurn, log, readSoul: (id) => options.readSoul(id) }, trunk, input, sink, input.fork.turnOpId)
      }
      const state = await openSession(botId, input, sink)
      return {
        async deliver(turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
          return await runTurn(state, sink, input.bot.id, turn, signal)
        },
        async cancel(cause) {
          state.handle.agent.cancel({ kind: 'user', reason: cause } as unknown as AgentCancelCause)
        },
      } satisfies BackendSession
    },
    // Design 011 F7: the trunk agent exists and the registry can report turn boundaries — the permanent half (a registry
    // without them never forks, L2's final refusal); whether a turn has COMPLETED yet is `forkReady` (L21), so a trunk
    // on its first turn reads 「尚未就绪」, not 「不支持」. Both synchronous, never throwing.
    canFork(botId, roomId) {
      try {
        return agentRegistry().turnBoundaryOf !== undefined
      } catch (error) {
        log('backend.canForkFailed', { botId, roomId, reason: String(error) })
        return false
      }
    },
    // Design 011 L21: the trunk's log has a completed turn to fork from (the host's own `latestCompletedPrefixBoundary` rule).
    forkReady(botId, roomId) {
      const state = live.get(sessionKey(botId, roomId))
      if (state === undefined) return false
      try {
        // A prototype method of the real registry (`this.turnBoundaryProjectionHandle`): unbound it throws, and the
        // real-machine trunk then always read `trunk-busy` (first dsh 0.4 real-machine fork check, 2026-12-28).
        const registry = agentRegistry()
        const boundaryOf = registry.turnBoundaryOf
        return boundaryOf !== undefined && hasCompletedTurn(boundaryOf.call(registry, state.handle.agent.session))
      } catch (error) {
        log('backend.forkReadyFailed', { botId, roomId, reason: String(error) })
        return false
      }
    },
    // The worker session lives in `./worker.ts`; this half hands it the closures of this one (registry, preset mount, route pick, the live table).
    openWorker: (input, worker) => openWorkerAgent({
      registry: agentRegistry, mountPreset, accountModel, needsRoutePick, workers,
      registrar: options.registrar, log, workerRunMaxMs, workerCancelWaitMs,
    }, input, worker),

    async probeReply(_bot, operationId): Promise<ProbeReply> {
      // In-process outputs only: after a restart nothing can be read back → `unreadable` (F18 asks the human).
      const text = outputs.get(operationId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },
    async dispose() {
      for (const [dispatchId, worker] of [...workers]) {
        await worker.cancel('plugin disposed').catch((error: unknown) => { log('worker.disposeFailed', { dispatchId, reason: String(error) }) })
      }
    },

    async disposeBot(botId): Promise<void> {
      try {
        for (const [dispatchId, worker] of [...workers]) {
          if (worker.botId !== botId) continue
          await worker.cancel('bot removed').catch((error: unknown) => { log('worker.disposeFailed', { dispatchId, reason: String(error) }) })
        }
        // Every room of the bot (design 003 N2): the agent of each goes.
        for (const key of [...live.keys()]) {
          if (key.startsWith(`${botId}\u0000`)) await disposeSession(key, botId, 'bot removed')
        }
      } catch (error) {
        // The port promises "never throws": the orchestrator deleted the bot row first.
        log('backend.disposeBotFailed', { botId, reason: String(error) })
      }
    },

    async disposeRoom(botId, roomId) {
      const key = sessionKey(botId, roomId)
      // Design 011 (L8): the room's forks — keyed `${key}\u0000<turnOpId>` by `./fork.ts` — end with their trunk, each aborted then disposed.
      for (const forkKey of [...live.keys()]) {
        if (forkKey.startsWith(`${key}\u0000`)) await disposeSession(forkKey, botId, 'room removed')
      }
      await disposeSession(key, botId, 'room removed')
    },
  }
}
