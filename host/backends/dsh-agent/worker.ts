/**
 * The dsh-agent worker session (S6, ADR-13 dsh-agent column), split from `./index.ts` when design 010 made it grow: one agent
 * per dispatch on the worktree cwd with the worker preamble as its persona section, the worker tools registered under
 * `workerDispatchId`, approvals refused, the task as the first `followup`; the sink's `onStatus` tells `host/dispatch` how the
 * run ended (F14 / F12) and the agent is disposed.
 *
 * Design 010 R2: with `WorkerInput.resumeSessionId` the round resumes the previous round's agent instead — `registry.resume`,
 * as the turn path does: the stored session keeps its worktree cwd and its transcript (the task and all of its context), the
 * tools are re-registered under the NEW dispatch id, and the revision is its next `followup`. Whatever makes the resume fail
 * (a host without session persistence, a live handle still holding the write claim, an unknown id — L32) opens a fresh agent on
 * `freshBrief` and reports `mode: 'fresh'`: the bot is never told a resume happened that did not. R3: `WorkerInput.onSession`
 * receives the mode and the agent's session id before the open resolves.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { AgentCancelCause, SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '../../../shared/protocol/enums.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSink, type BotBackendInput, type ToolRegistrar, type WorkerInput, type WorkerSession,
} from '../../ports.ts'
import type { Log } from '../process.ts'
import type { AgentFailure, AgentRegistryLike, EventSource } from './shared.ts'

/** Live workers by dispatch id; `botId` is what `disposeBot` finds a bot's workers by. */
export interface WorkerEntry {
  readonly botId: string
  readonly handle: AgentHandle
  readonly cancel: (cause: string) => Promise<void>
}

/** What `index.ts` hands over: the registry, the preset mount, the route pick and the live-worker table `dispose` / `disposeBot` walk. */
export interface WorkerDeps {
  readonly registry: () => AgentRegistryLike
  readonly mountPreset: (agentCtx: Context) => Promise<string | undefined>
  /** The signed-in route's first model (a worker on a host without a default model gets it, once). */
  readonly accountModel: () => Promise<{ readonly provider: string; readonly model: string } | undefined>
  readonly needsRoutePick: (failure: AgentFailure) => boolean
  readonly workers: Map<string, WorkerEntry>
  readonly registrar: ToolRegistrar | undefined
  readonly log: Log
  readonly workerRunMaxMs: number
  /** How long a cancel waits for the agent's dispose before it lets the caller go (the same bound as the host's retire wait). */
  readonly workerCancelWaitMs: number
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

export async function openWorkerAgent(deps: WorkerDeps, input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession> {
  const { log } = deps
  const dispatchId = worker.dispatchId
  // The dispatch id is the worker's identity for `host/tools` (worker scope) and for the preamble.
  if (dispatchId === undefined) throw new BackendOpenError('config', false, 'a dsh-agent worker needs its dispatch id')
  const registry = deps.registry()
  const resumeSessionId = worker.resumeSessionId
  // What a fresh agent reads as its task (preamble and first followup): the round's own text, or the pointer brief when this
  // open is a resume that fell back (R2). A resumed agent reads the revision, which `worker.task` already is.
  let brief = worker.task
  let lastError: AgentFailure | undefined
  const setup = async (agentCtx: Context, agent: { readonly session: { readonly id: string } }): Promise<void> => {
    // The composition a host chat session gets: the preset's plugin tree (shell, file, …) joins
    // the agent scope first, so the worker has the host's shell and file tools.
    await deps.mountPreset(agentCtx)
    agentCtx.on('agent/error', (payload: { error?: unknown } | undefined) => {
      const error = payload?.error
      const code = typeof (error as { code?: unknown } | undefined)?.code === 'string' ? (error as { code: string }).code : ''
      lastError = { message: error instanceof Error ? error.message : String(error ?? 'the agent reported an error'), code }
    })
    agentCtx.systemPrompt.section({
      name: `bot-rooms:worker:${String(dispatchId)}`,
      order: agentCtx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
      text: workerPreamble({ botName: input.bot.name, task: brief, worktreePath: worker.worktreePath, dispatchId }),
    })
    // Workers never ask a human in v1: the approval bridge fails closed (design 3.5 worker sink).
    ;(agentCtx as unknown as EventSource).on('approval/request', async () => 'unavailable' as ApprovalOutcome)
    try {
      deps.registrar?.register(agentCtx as unknown as object, input.bot.id, { sessionId: agent.session.id, workerDispatchId: dispatchId })
    } catch (error) {
      // Without the worker tools the worker cannot report at all: the dispatch would run to its budget.
      log('tools.registerFailed', { botId: input.bot.id, dispatchId, reason: String(error) })
    }
  }
  let handle: AgentHandle | undefined
  let mode: 'resume' | 'fresh' = 'resume'
  if (resumeSessionId !== undefined) {
    try {
      // Like the turn path: resume takes no cwd — the stored session keeps the worktree it was created on (N2).
      handle = await registry.resume({ resumeSessionId: brandString<SessionId>(resumeSessionId), setup })
    } catch (error) {
      log('worker.resumeFailed', { botId: input.bot.id, dispatchId, reason: String(error) })
      mode = 'fresh'
      brief = worker.freshBrief ?? worker.task
    }
  }
  if (handle === undefined) {
    mode = 'fresh'
    try {
      handle = await registry.create({ sessionId: brandString<SessionId>(`bot-rooms-worker-${dispatchId}-${randomUUID()}`), meta: { cwd: worker.worktreePath }, setup })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new BackendOpenError(/factory/iu.test(message) ? 'no-factory' : 'config', false, message)
    }
  }
  const agent = handle
  // R2 / R3: the mode that ran and the session id (the resumed one, or the fresh agent's own) reach host/dispatch before the
  // round is told the open succeeded; a throwing callback is the log's, never the open's.
  try { worker.onSession?.({ mode, sessionId: agent.agent.session.id }) } catch (error) { log('worker.sessionReportFailed', { botId: input.bot.id, dispatchId, reason: String(error) }) }
  const controller = new AbortController()
  let settled = false
  let disposing: Promise<void> | undefined
  const finish = async (status: Parameters<BackendSink['onStatus']>[0] | undefined): Promise<void> => {
    // A second caller (the run chain after `cancel`) waits for the same dispose, so `ended` never resolves before the agent is really gone.
    if (settled) { await disposing; return }
    settled = true
    clearTimeout(timer)
    if (status !== undefined && !controller.signal.aborted) {
      try { worker.sink.onStatus(status) } catch (error) { log('worker.statusFailed', { dispatchId, reason: String(error) }) }
    }
    deps.workers.delete(dispatchId)
    disposing = agent.dispose().catch((error: unknown) => { log('worker.disposeFailed', { dispatchId, reason: String(error) }) })
    await disposing
  }
  const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(deps.workerRunMaxMs)} ms`)) }, deps.workerRunMaxMs)
  timer.unref?.()
  const cancel = async (cause: string): Promise<void> => {
    controller.abort(new TurnCancelled(cause))
    agent.agent.cancel({ kind: 'user', reason: cause } as unknown as AgentCancelCause)
    // Bounded like the other two backends: a dispose that never settles (the host's own loop teardown) must not hold the caller
    // — a follow-up's lineage lock, pool slot and claim — for good; the record is settled before a cancel is ever awaited.
    const done = finish(undefined)
    const inTime = await Promise.race([done.then(() => true), new Promise<false>((resolve) => { setTimeout(() => { resolve(false) }, deps.workerCancelWaitMs).unref?.() })])
    if (!inTime) log('worker.cancelIncomplete', { dispatchId, waitMs: deps.workerCancelWaitMs })
  }
  deps.workers.set(dispatchId, { botId: input.bot.id, handle: agent, cancel })
  log('worker.open', { botId: input.bot.id, dispatchId, ...(resumeSessionId === undefined ? {} : { resumed: mode === 'resume' }) })
  const prompt = (): void => {
    agent.agent.followup(createUserMessage({ content: [{ type: 'text', text: brief }], source: { kind: 'user' } }))
  }
  // L36: the first message is delivered before the open answers, so an agent that refuses it (a synchronous `followup` throw)
  // fails the open — host/dispatch's failOpen: record failed, no receipt — instead of settling a round unknown that never got
  // its message; the agent is disposed like any ended run. Later messages (the route pick) stay in the chain.
  try { prompt() } catch (error) {
    await finish(undefined)
    throw new BackendOpenError('config', false, `delivering the task to the worker agent failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  // The run chain; both ways out end in `finish`, which catches the dispose's own error, so `run` never rejects.
  const run = (async (): Promise<void> => {
    try {
      await agent.agent.whenIdle()
      if (!controller.signal.aborted && lastError !== undefined && deps.needsRoutePick(lastError)) {
        // Same route pick as a bot turn: a worker on a host without a default model gets the
        // signed-in route's first model, once.
        const picked = await deps.accountModel()
        if (picked !== undefined) {
          lastError = undefined
          agent.agent.model.select(picked)
          log('backend.accountRouteFallback', { dispatchId, provider: picked.provider, model: picked.model })
          prompt()
          await agent.agent.whenIdle()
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
  // Design 010 L13: `ended` is the run chain — it resolves once `finish` disposed the agent, which is the real end of the execution.
  return { cancel, ended: run }
}
