/**
 * host/dispatch (design 3.4 `DispatchFacade`, I8, ADR-9, C18; F10–F14): table `dispatches`, the
 * worker pool (3 / bot, 8 global), the progress card (coalesced ≥ 1 s per card through the system
 * `card-patch` command) and the once-only `worker_done`. Workers are opened through
 * `BotBackend.openWorker`; the worktree through the `GitWorktree` port (git subprocess adapter).
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import { validateWorkerDone, type OpenWork, type WorkerDoneInput } from '../../shared/domain/index.ts'
import type { BotsFacade, DispatchFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import type { BotBackendInput, GitWorktree, ProgressStep, WorkerInput, WorkerSession } from '../ports.ts'
import { toDispatch, type DispatchRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface DispatchDeps {
  readonly storage: Pick<Storage, 'dispatches' | 'rooms' | 'posts'>
  readonly bots: Pick<BotsFacade, 'get'>
  readonly worktree: GitWorktree | undefined
  /** `BotBackend.openWorker` for the bot's agent kind; undefined = the backend cannot run workers. */
  readonly openWorker: ((input: BotBackendInput, worker: WorkerInput) => Promise<WorkerSession>) | undefined
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  readonly now?: (() => number) | undefined
  readonly retry?: RetryOptions | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface DispatchModule extends DispatchFacade {
  /** I6 close guard: live worker state of an item. */
  openWorkOf(itemId: string): OpenWork
  /** 5.3: `running` records with no live worker after a restart become `unknown` (F14). */
  recover(): Promise<void>
  dispose(): Promise<void>
}

export function createDispatch(deps: DispatchDeps): DispatchModule {
  const table = deps.storage.dispatches
  const now = deps.now ?? (() => Date.now())
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const log = deps.log ?? (() => undefined)
  const workers = new Map<string, WorkerSession>()
  /** Progress coalescing (design 4.3): steps buffered per card, flushed at most once per second. */
  const buffered = new Map<string, ProgressStep[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const requireRunning = (dispatchId: string): DispatchRecord => {
    const record = table.get(dispatchId)
    if (record === undefined) throw new BotRoomsError('UnknownDispatch', dispatchId)
    if (record.state !== 'running') throw new BotRoomsError('AlreadyReported', `${dispatchId} is ${record.state}`)
    return record
  }

  async function flush(dispatchId: string): Promise<void> {
    const timer = timers.get(dispatchId)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(dispatchId)
    const steps = buffered.get(dispatchId) ?? []
    buffered.delete(dispatchId)
    const record = table.get(dispatchId)
    if (record === undefined || record.progressPostId === undefined) return
    const card = deps.storage.posts.get(record.roomId, record.progressPostId)?.card
    const existing = card?.type === 'worker' ? card.steps ?? [] : []
    await deps.enqueueSystem(record.roomId, {
      type: 'card-patch', roomId: record.roomId, postId: record.progressPostId,
      patch: { steps: [...existing, ...steps.map((step) => ({ ...step }))] },
    })
  }

  const scheduleFlush = (dispatchId: string): void => {
    if (timers.has(dispatchId)) return
    const timer = setTimeout(() => { void flush(dispatchId).catch((error: unknown) => { console.error(`bot-rooms.dispatch: progress flush failed: ${String(error)}`) }) }, LIMITS.progressCoalesceMs)
    timer.unref?.()
    timers.set(dispatchId, timer)
  }

  async function settleCard(record: DispatchRecord, state: 'done' | 'failed' | 'terminated' | 'unknown'): Promise<void> {
    if (record.progressPostId === undefined) return
    await deps.enqueueSystem(record.roomId, { type: 'card-patch', roomId: record.roomId, postId: record.progressPostId, patch: { state } })
  }

  const module: DispatchModule = {
    get: (dispatchId) => {
      const record = table.get(dispatchId)
      return record === undefined ? undefined : toDispatch(record)
    },
    list: (botId) => table.list().filter((record) => botId === undefined || record.botId === botId).map(toDispatch),

    async start(botId, input) {
      const bot = deps.bots.get(botId)
      if (bot === undefined) throw new BotRoomsError('BotNotFound', botId)
      const room = deps.storage.rooms.get(input.roomId)
      if (room === undefined) throw new BotRoomsError('RoomNotFound', input.roomId)
      const repo = input.repo ?? room.defaultWorkingDir
      if (repo === undefined) throw new BotRoomsError('NoDefaultWorkingDir', input.roomId)
      if (input.repo !== undefined && !bot.workingDirs.includes(input.repo)) throw new BotRoomsError('NotYourRepo', input.repo)
      const live = table.list().filter((record) => record.state === 'running')
      if (live.filter((record) => record.botId === botId).length >= LIMITS.workersPerBotMax) throw new BotRoomsError('TooManyWorkers', `${botId} >= ${LIMITS.workersPerBotMax}`)
      if (live.length >= LIMITS.workersGlobalMax) throw new BotRoomsError('TooManyWorkers', `global >= ${LIMITS.workersGlobalMax}`)
      if (deps.worktree === undefined) throw new BotRoomsError('WorktreeFailed', 'no git worktree backend is configured')
      const id = newId('disp')
      // F10 / F11: a failing `git worktree add` fails the dispatch before any worker exists.
      const prepared = await deps.worktree.prepare(repo, `bot-rooms/${id}`)
      const branch = `bot-rooms/${id}`
      const at = now()
      const record: DispatchRecord = {
        id, roomId: input.roomId, botId, ...(input.itemId === undefined ? {} : { itemId: input.itemId }), repo, task: input.task, branch,
        worktreePath: prepared.path, baseCommit: prepared.baseCommit, state: 'running', worker: { pid: undefined, sessionId: undefined },
        progressPostId: undefined, startedAt: at,
      }
      await withStorageRetry(() => table.create(id, record), retry)
      const postId = await deps.enqueueSystem(input.roomId, {
        type: 'worker-card', roomId: input.roomId, dispatchId: id, task: input.task, branch, botId,
      })
      await withStorageRetry(() => table.update(id, (current) => ({ ...current, progressPostId: String(postId) })), retry)
      log('dispatch.start', { dispatchId: id, botId, repo, branch })
      if (deps.openWorker === undefined) {
        await withStorageRetry(() => table.update(id, (current) => ({ ...current, state: 'failed', settledAt: now(), reason: 'no worker backend' })), retry)
        await settleCard(table.get(id) as DispatchRecord, 'failed')
        throw new BotRoomsError('BackendUnavailable', `agent kind '${bot.agent.kind}' cannot run workers`)
      }
      const session = await deps.openWorker({ bot, cwd: prepared.path }, {
        worktreePath: prepared.path, task: input.task,
        sink: {
          onStatus: () => undefined,
          // Workers never ask a human in v1: a permission request fails closed.
          onApproval: () => Promise.resolve('unavailable' as const),
          onProgress: (step) => module.progress(id, step),
        },
      })
      workers.set(id, session)
      return toDispatch(table.get(id) as DispatchRecord)
    },

    async report(dispatchId, workerDone: WorkerDoneInput) {
      const record = requireRunning(dispatchId)
      const validation = validateWorkerDone(workerDone)
      if (!validation.ok) throw new BotRoomsError(validation.code, workerDone.subject)
      const state = validation.outcome === 'succeeded' ? 'succeeded' : 'failed'
      await flush(dispatchId)
      await withStorageRetry(() => table.update(dispatchId, (current) => ({
        ...current, state, settledAt: now(), reason: workerDone.body || undefined,
      })), retry)
      await settleCard(record, validation.outcome === 'succeeded' ? 'done' : 'failed')
      log('dispatch.done', { dispatchId, state })
      workers.delete(dispatchId)
    },

    async progress(dispatchId, step) {
      requireRunning(dispatchId)
      let steps = buffered.get(dispatchId)
      if (steps === undefined) {
        steps = []
        buffered.set(dispatchId, steps)
      }
      steps.push(step)
      scheduleFlush(dispatchId)
    },

    openWorkOf(itemId) {
      return {
        workers: table.list()
          .filter((record) => record.itemId === itemId && (record.state === 'running' || record.state === 'unknown'))
          .map((record) => ({ dispatchId: record.id, state: record.state === 'running' ? 'working' as const : 'unknown' as const })),
      }
    },

    async recover() {
      // F14: a `running` record whose worker did not survive the restart is `unknown`, never silently `failed`.
      for (const record of table.list()) {
        if (record.state !== 'running' || workers.has(record.id)) continue
        await withStorageRetry(() => table.update(record.id, (current) => ({ ...current, state: 'unknown', settledAt: now(), reason: 'host restarted' })), retry)
        await settleCard(record, 'unknown')
      }
    },

    async dispose() {
      for (const [dispatchId, session] of workers) {
        await session.cancel('plugin disposed').catch(() => undefined)
        workers.delete(dispatchId)
      }
      for (const [dispatchId, timer] of timers) {
        clearTimeout(timer)
        await flush(dispatchId).catch(() => undefined)
      }
      timers.clear()
    },
  }
  return module
}
