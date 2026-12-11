/**
 * `BotBackend` adapter for dsh's own agent loop (design 3.5 column `dsh-agent`, ADR-4 / ADR-7, Q6).
 * One agent per bot: `ctx.agents.create` / `resume` (`packages/core/agent/src/index.ts:455,474`),
 * persona as an agent-scoped `systemPrompt.section` (`packages/preset/persona/src/index.ts:55`),
 * memory injected before a turn (`agent.inject`, `runtime-types.ts:271`), delivery through
 * `agent.followup` (`runtime-types.ts:252`) + `whenIdle`, reply read from `session/event`
 * `assistant/message`, approvals from the scoped `approval/request` waterfall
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

export interface DshAgentBackendOptions {
  readonly ctx: Context
  /** SOUL.md of the bot (persona section text). */
  readonly readSoul: (botId: string) => Promise<string>
  /** MEMORY.md of the bot, injected before a turn when it changed since the last one. */
  readonly readMemory: (botId: string) => Promise<string>
  /** Session ids of earlier runs (`backends` table, weak); resume is attempted before create. */
  readonly knownSession?: ((botId: string) => string | undefined) | undefined
  readonly onSession?: ((botId: string, sessionId: string) => void) | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly registrar?: ToolRegistrar | undefined
  /** Mounts the bot home `skills/` provider into the agent scope (`backends/skills-home`). */
  readonly skills?: SkillMount | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
  readonly workerRunMaxMs?: number | undefined
}

interface Live {
  readonly handle: AgentHandle
  sink: BackendSink
  /** operationId of the turn being delivered; approvals raised meanwhile belong to it. */
  turnOpId: string
  output: string
  lastMemory: string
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

export function createDshAgentBackend(options: DshAgentBackendOptions): BotBackend & DisposableBackend {
  const { ctx } = options
  const log = options.log ?? (() => undefined)
  const live = new Map<string, Live>()
  const outputs = new Map<string, string>()
  const workers = new Map<string, { readonly handle: AgentHandle; readonly cancel: (cause: string) => Promise<void> }>()
  const workerRunMaxMs = options.workerRunMaxMs ?? LIMITS.workerRunMaxMs

  // `session/event`(session, event) — packages/core/session/src/index.ts:75
  ;(ctx as unknown as EventSource).on('session/event', (session: SessionLike, event: SessionEvent) => {
    for (const state of live.values()) {
      if (state.handle.agent.session.id !== session.id) continue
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

  async function openSession(botId: string, input: BotBackendInput, sink: BackendSink): Promise<Live> {
    const existing = live.get(botId)
    if (existing !== undefined) return existing
    const registry = agentRegistry()
    const soul = await options.readSoul(botId)
    const memory = await options.readMemory(botId)
    const setup = (agentCtx: Context, agent: { readonly session: { readonly id: string } }): void => {
      // ADR-7: persona is a prompt section (no model preset); memory only returns through the tool.
      agentCtx.systemPrompt.section({
        name: `bot-rooms:persona:${botId}`,
        order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: `${soul}\n\nYour persistent memory lives in MEMORY.md in your home directory; write it only through the bot-rooms memory tool.`,
      })
      // `approval/request`(req, next) waterfall — docs/subsystems/approval.md:152-165
      ;(agentCtx as unknown as EventSource).on('approval/request', async (req: ApprovalRequestLike, next: () => Promise<ApprovalOutcome>) => {
        if (options.isAllowed?.(botId, req.toolName) === true) return 'allowed-once' as ApprovalOutcome
        const state = live.get(botId)
        if (state === undefined) return next()
        return await state.sink.onApproval({
          callId: req.callId ?? '', toolName: req.toolName, ...(req.reason === undefined ? {} : { reason: req.reason }), turnOpId: state.turnOpId,
        }) as ApprovalOutcome
      })
      try {
        // `AgentSetup`(agentCtx, agent) — packages/core/agent/src/index.ts:55-58. The session id comes
        // from the backend's own binding, so a tool never trusts an argument for identity.
        options.registrar?.register(agentCtx as unknown as object, botId, { sessionId: agent.session.id, workerDispatchId: undefined })
      } catch (error) {
        // R4 / 3.4 ToolRegistrar: a failing registration is a warning; the turn still runs (F1 shows the gap).
        log('tools.registerFailed', { botId, reason: String(error) })
      }
      // 3.5 skills row: the home `skills/` join this agent's layer; a missing skill service only logs.
      options.skills?.attach(agentCtx as unknown as object, botId)
    }
    const meta = input.cwd === undefined ? {} : { cwd: input.cwd }
    const known = options.knownSession?.(botId)
    let handle: AgentHandle
    try {
      handle = known === undefined
        ? await registry.create({ sessionId: brandString<SessionId>(`bot-rooms-${botId}-${randomUUID()}`), meta, setup })
        : await registry.resume({ resumeSessionId: brandString<SessionId>(known), setup })
      if (known === undefined || handle.agent.session.id !== known) {
        options.onSession?.(botId, handle.agent.session.id)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new BackendOpenError(/factory/iu.test(message) ? 'no-factory' : 'config', false, message)
    }
    const state: Live = { handle, sink, turnOpId: '', output: '', lastMemory: memory }
    live.set(botId, state)
    return state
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
          const cancel = (): void => { state.handle.agent.cancel({ kind: 'user' } as AgentCancelCause) }
          signal.addEventListener('abort', cancel, { once: true })
          try {
            state.handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: turn.body }], source: { kind: 'user' } }))
            await state.handle.agent.whenIdle()
            if (signal.aborted) throw new TurnCancelled(String(signal.reason))
            if (state.output.length === 0) throw new BackendOpenError('protocol', false, 'the agent finished its turn without a text reply')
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
      const setup = (agentCtx: Context, agent: { readonly session: { readonly id: string } }): void => {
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
      workers.set(dispatchId, { handle, cancel })
      log('worker.open', { botId: input.bot.id, dispatchId })
      void (async () => {
        try {
          handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: worker.task }], source: { kind: 'user' } }))
          await handle.agent.whenIdle()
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
  }
}
