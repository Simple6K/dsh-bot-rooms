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
 * Workers (S6): `openWorker` starts one independent agent per dispatch on the worktree cwd with the
 * worker preamble as its persona section and the worker tools registered under
 * `workerDispatchId` (ADR-13 dsh-agent column); the task is the first `followup`. The worker reports
 * through `bot-rooms_worker_done`; when its run ends — idle without a report, a crash, or the
 * `LIMITS.workerRunMaxMs` budget — the sink's `onStatus` tells `host/dispatch` (F14 / F12) and the
 * agent is disposed (a worker session is never resumed).
 *
 * Design 002 S4: `disposeBot` is the one place a bot's own agent scope ends — a deleted bot's workers
 * are cancelled and its agent handle disposed (`AgentHandle.dispose`, `lib/types/index.d.ts:166-176`).
 */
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
  type BackendSession, type BackendSink, type BotBackend, type BotBackendInput, type DisposableBackend, type ProbeReply, type SkillMount,
  type ToolRegistrar, type TurnInput, type TurnOutput, type WorkerSession,
} from '../../ports.ts'
import { sessionKey } from '../session-key.ts'
import { activityEventsOf, reportActivity } from './activity.ts'

export interface DshAgentBackendOptions {
  readonly ctx: Context
  /** SOUL.md of the bot (persona section text). */
  readonly readSoul: (botId: string) => Promise<string>
  /** MEMORY.md of the bot, injected before a turn when it changed since the last one. */
  readonly readMemory: (botId: string) => Promise<string>
  /** Session ids of earlier runs per (bot, room) (`backends` table, weak); resume is attempted before create. */
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: ((botId: string, roomId: string | undefined, sessionId: string) => void) | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly registrar?: ToolRegistrar | undefined
  /** Mounts the bot home `skills/` provider into the agent scope (`backends/skills-home`). */
  readonly skills?: SkillMount | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
  readonly workerRunMaxMs?: number | undefined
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

/** One failed step or turn as `agent/error` reported it (`runtime-types.ts:430`). */
interface AgentFailure {
  readonly message: string
  readonly code: string
}

interface Live {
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
}

/**
 * Whether a failure means "this route has no credential" (the API-key route's `MISSING_CREDENTIAL`,
 * `packages/llm/llm-deepseek-api-key/src/index.ts:64-66`): retrying the same route cannot help, but
 * the signed-in route may.
 */
export function isMissingCredential(failure: AgentFailure): boolean {
  return failure.code === 'MISSING_CREDENTIAL' || /no API key for provider route/iu.test(failure.message)
}

/** The host recorded no default model, so the agent has none to run on (ADR-7: the bot presets none). */
export function isNoModelSelection(failure: AgentFailure): boolean {
  return /has no provider\/model|no model selection/iu.test(failure.message)
}

/** Failures a route pick can cure: no credential on the default route, or no selection at all. */
export function needsRoutePick(failure: AgentFailure): boolean {
  return isMissingCredential(failure) || isNoModelSelection(failure)
}

/** `ctx.agents` as used here (`packages/core/agent/src/index.ts:455,474`). */
interface AgentRegistryLike {
  create(options: Parameters<Context['agents']['create']>[0]): Promise<AgentHandle>
  resume(options: Parameters<Context['agents']['resume']>[0]): Promise<AgentHandle>
}

/** `assistant/message` text blocks joined (`loader-smoke/src/agent-turn.ts:31-34`). */
function assistantText(event: SessionEvent): string | undefined {
  if (event.type !== 'assistant/message') return undefined
  const blocks = event.data.message.content.filter((block) => block.type === 'text')
  return blocks.length === 0 ? undefined : blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

/**
 * The `Events` augmentations of `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-user-approval` do not
 * reach our program through the `link:` checkout under `preserveSymlinks` (recorded in DECISIONS),
 * so both event subscriptions are typed structurally against the signatures read from source.
 */
interface EventSource {
  on(name: string, listener: (...args: any[]) => unknown): () => void
}

interface SessionLike {
  readonly id: string
}

interface ApprovalRequestLike {
  readonly toolName: string
  readonly callId?: string | undefined
  readonly reason?: string | undefined
}

/** Exported for the worker preamble test; the same text shape as the cli-acp `workerPrompt`. */
export function workerPreamble(parts: { readonly botName: string; readonly task: string; readonly worktreePath: string; readonly dispatchId: string }): string {
  return [
    `You are a dispatched worker of bot "${parts.botName}". Work only inside the current working directory (a git worktree prepared for this task: ${parts.worktreePath}).`,
    'Report meaningful steps with the bot-rooms_progress_update tool.',
    'When finished (or failed) report exactly once with the bot-rooms_worker_done tool, as the last thing you do: outcome succeeded if the task was completed, otherwise failed; body in three sentences — what you did, what you found, what remains.',
    'You cannot ask the human anything: a permission request is refused. Do not dispatch other workers.',
    `## Task\n${parts.task}`,
  ].join('\n\n')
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
  const workers = new Map<string, { readonly botId: string; readonly handle: AgentHandle; readonly cancel: (cause: string) => Promise<void> }>()
  const workerRunMaxMs = options.workerRunMaxMs ?? LIMITS.workerRunMaxMs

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
    // The listeners below run inside the agent scope, which exists before the state does: they read it through this slot.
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
        options.registrar?.register(agentCtx as unknown as object, botId, { sessionId: agent.session.id, workerDispatchId: undefined, roomId: input.roomId })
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

    const meta = input.cwd === undefined ? {} : { cwd: input.cwd }
    const known = restarted ? undefined : options.knownSession?.(botId, roomId)
    let handle: AgentHandle
    try {
      handle = known === undefined
        ? await registry.create({ sessionId: brandString<SessionId>(`bot-rooms-${botId}-${roomId ?? 'noroom'}-${randomUUID()}`), meta, setup })
        : await registry.resume({ resumeSessionId: brandString<SessionId>(known), setup })
      if (known === undefined || handle.agent.session.id !== known) {
        options.onSession?.(botId, roomId, handle.agent.session.id)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new BackendOpenError(/factory/iu.test(message) ? 'no-factory' : 'config', false, message)
    }
    const state: Live = { botId, handle, cwd: input.cwd, sink, turnOpId: '', output: '', lastMemory: memory }
    stateRef = state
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
      const state = await openSession(input.bot.id, input, sink)
      return {
        async deliver(turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
          const memory = await options.readMemory(input.bot.id)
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
                log('backend.accountRouteFallback', { botId: input.bot.id, provider: picked.provider, model: picked.model })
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
        },
        async cancel(cause) {
          state.handle.agent.cancel({ kind: 'user', reason: cause } as unknown as AgentCancelCause)
        },
      } satisfies BackendSession
    },
    async openWorker(input, worker): Promise<WorkerSession> {
      const dispatchId = worker.dispatchId
      // The dispatch id is the worker's identity for `host/tools` (worker scope) and for the preamble.
      if (dispatchId === undefined) throw new BackendOpenError('config', false, 'a dsh-agent worker needs its dispatch id')
      const registry = agentRegistry()
      const sessionId = brandString<SessionId>(`bot-rooms-worker-${dispatchId}-${randomUUID()}`)
      let lastError: AgentFailure | undefined
      const setup = async (agentCtx: Context, agent: { readonly session: { readonly id: string } }): Promise<void> => {
        // The composition a host chat session gets: the preset's plugin tree (shell, file, …) joins
        // the agent scope first, so the worker has the host's shell and file tools.
        await mountPreset(agentCtx)
        agentCtx.on('agent/error', (payload: { error?: unknown } | undefined) => {
          const error = payload?.error
          const code = typeof (error as { code?: unknown } | undefined)?.code === 'string' ? (error as { code: string }).code : ''
          lastError = { message: error instanceof Error ? error.message : String(error ?? 'the agent reported an error'), code }
        })
        agentCtx.systemPrompt.section({
          name: `bot-rooms:worker:${String(dispatchId)}`,
          order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
          text: workerPreamble({ botName: input.bot.name, task: worker.task, worktreePath: worker.worktreePath, dispatchId }),
        })
        // Workers never ask a human in v1: the approval bridge fails closed (design 3.5 worker sink).
        ;(agentCtx as unknown as EventSource).on('approval/request', async () => 'unavailable' as ApprovalOutcome)
        try {
          options.registrar?.register(agentCtx as unknown as object, input.bot.id, { sessionId: agent.session.id, workerDispatchId: dispatchId })
        } catch (error) {
          // Without the worker tools the worker cannot report at all: the dispatch would run to its budget.
          log('tools.registerFailed', { botId: input.bot.id, dispatchId, reason: String(error) })
        }
      }
      let handle: AgentHandle
      try {
        handle = await registry.create({ sessionId, meta: { cwd: worker.worktreePath }, setup })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new BackendOpenError(/factory/iu.test(message) ? 'no-factory' : 'config', false, message)
      }
      const controller = new AbortController()
      let settled = false
      const finish = async (status: Parameters<BackendSink['onStatus']>[0] | undefined): Promise<void> => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (status !== undefined && !controller.signal.aborted) {
          try { worker.sink.onStatus(status) } catch (error) { log('worker.statusFailed', { dispatchId, reason: String(error) }) }
        }
        workers.delete(dispatchId)
        await handle.dispose().catch((error: unknown) => { log('worker.disposeFailed', { dispatchId, reason: String(error) }) })
      }
      const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(workerRunMaxMs)} ms`)) }, workerRunMaxMs)
      timer.unref?.()
      const cancel = async (cause: string): Promise<void> => {
        controller.abort(new TurnCancelled(cause))
        handle.agent.cancel({ kind: 'user', reason: cause } as unknown as AgentCancelCause)
        await finish(undefined)
      }
      workers.set(dispatchId, { botId: input.bot.id, handle, cancel })
      log('worker.open', { botId: input.bot.id, dispatchId })
      void (async () => {
        try {
          const prompt = (): void => {
            handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: worker.task }], source: { kind: 'user' } }))
          }
          prompt()
          await handle.agent.whenIdle()
          if (!controller.signal.aborted && lastError !== undefined && needsRoutePick(lastError)) {
            // Same route pick as a bot turn: a worker on a host without a default model gets the
            // signed-in route's first model, once.
            const picked = await accountModel()
            if (picked !== undefined) {
              lastError = undefined
              handle.agent.model.select(picked)
              log('backend.accountRouteFallback', { dispatchId, provider: picked.provider, model: picked.model })
              prompt()
              await handle.agent.whenIdle()
            }
          }
          if (lastError !== undefined && !controller.signal.aborted) {
            log('worker.agentError', { dispatchId, code: lastError.code, reason: lastError.message })
          }
          await finish(controller.signal.aborted ? undefined : { kind: 'idle' })
        } catch (error) {
          await finish(controller.signal.aborted ? undefined : { kind: 'error', reason: error instanceof Error ? error.message : String(error) })
        }
      })()
      return { cancel }
    },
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
      await disposeSession(sessionKey(botId, roomId), botId, 'room removed')
    },
  }
}
