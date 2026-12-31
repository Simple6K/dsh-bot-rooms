import { mkdir } from 'node:fs/promises'
import { codexOptions } from '../../../shared/domain/codex.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import type { CliDispatcher } from '../../cli/index.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed, type BackendSession, type BackendSink, type BotBackend,
  type BotBackendInput, type DisposableBackend, type SessionRecorder, type WorkerInput,
} from '../../ports.ts'
import { causeOf, type Log, type SpawnLike } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import { createCodexClient } from './client.ts'

export interface CodexOptions {
  readonly itemsAutoCreate?: boolean | undefined
  readonly spawn?: SpawnLike | undefined
  readonly dispatch?: CliDispatcher | undefined
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly handshakeMs?: number | undefined
  readonly workerRunMaxMs?: number | undefined
  readonly fallbackCwd?: ((bot: BotBackendInput['bot']) => string) | undefined
  readonly readSoul: (botId: string) => Promise<string>
  readonly readMemory: (botId: string) => Promise<string>
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly log?: Log | undefined
}

type Client = ReturnType<typeof createCodexClient>

interface Line {
  readonly input: BotBackendInput
  readonly worker?: WorkerInput
  readonly session: BackendSession
  sink: BackendSink
  id: string | undefined
  /** The thread has a rollout to fork from: it was resumed, or a turn of this process finished on it (a fresh thread has none). */
  completed: boolean
  client?: Client | undefined
  busy: boolean
  cancelled?: string | undefined
  disposed: boolean
}

/** Each delivery owns its process. Only a trunk's thread id survives a delivery or a session eviction. */
export function createCodexBackend(options: CodexOptions): BotBackend & DisposableBackend {
  const log = options.log ?? (() => undefined)
  const trunks = new Map<string, Line>()
  const live = new Set<Line>()
  const outputs = new Map<string, string>()
  let disposed = false

  function check(line: Line) {
    if (line.cancelled !== undefined || line.disposed || disposed) throw new TurnCancelled(line.cancelled ?? 'session disposed')
  }

  async function connect(line: Line) {
    const { input, worker, sink } = line
    const { bot, roomId, fork } = input
    if (!options.spawn) throw new BackendOpenError('no-factory', false, 'Codex needs ctx.subprocess.spawn')
    if (bot.agent.kind !== 'codex') throw new BackendOpenError('config', false, 'Expected a Codex bot')
    const { model, effort } = codexOptions(bot.agent.args)
    const cwd = worker?.worktreePath ?? input.cwd ?? options.fallbackCwd?.(bot)
    if (!cwd) throw new BackendOpenError('config', false, 'Codex needs a working directory')
    if (!worker && !input.cwd) await mkdir(cwd, { recursive: true, mode: 0o700 })
    const instructions = worker
      ? [
          'You are a worker for ' + bot.name + '. Work only inside your assigned git worktree. Do not ask questions or delegate.',
          'Report steps with room_progress. For earlier context use room_prev_round. Finish by calling room_worker_done exactly once, even on failure.',
        ]
      : [
          await options.readSoul(bot.id),
          'You are ' + bot.name + ', a member of a shared DSH bot room. Use the room tools for work items, worker dispatch and persistent memory. Answer hand-offs via room_handoff_reply.',
          'Persistent memory (edit only via room_memory_write):\n' + await options.readMemory(bot.id),
        ]
    check(line)
    const child = options.spawn({
      argv: [bot.agent.command, 'app-server', '--listen', 'stdio://'], cwd, graceMs: 1500,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    if (!child.stdin || !child.stdout) {
      void child.done.catch(() => undefined)
      child.terminate()
      throw new BackendOpenError('spawn', false, 'Codex stdio pipes unavailable')
    }
    const client = createCodexClient(child, {
      cwd, model, effort, instructions: instructions.join('\n\n'), sink, botId: bot.id, roomId: worker?.roomId ?? roomId,
      itemsAutoCreate: options.itemsAutoCreate, dispatchId: worker?.dispatchId, turnOpId: fork?.turnOpId, dispatch: options.dispatch, isAllowed: options.isAllowed,
      log, handshakeMs: options.handshakeMs ?? 30_000,
    })
    line.client = client
    const result = await client.open(line.id, fork !== undefined)
    check(line)
    // sessionIdLanded can pump the next fork synchronously during the awaited worktree write.
    line.id = result.sessionId
    line.completed = result.resumed
    if (worker) worker.onSession?.({ mode: result.resumed ? 'resume' : 'fresh', sessionId: result.sessionId })
    else if (!fork) {
      try {
        await options.onSession?.(bot.id, roomId, result.sessionId)
      } catch (error) {
        // A failed worktree write can dispose the session before rejecting. Keep the failure retryable.
        line.id = undefined
        throw new TurnFailed(causeOf(error))
      }
    }
    check(line)
    return result
  }

  async function retire(line: Line) {
    line.disposed = true
    const key = sessionKey(line.input.bot.id, line.input.roomId)
    if (trunks.get(key) === line) trunks.delete(key)
    live.delete(line)
    await line.client?.close()
  }

  async function openOnce(line: Line) {
    try {
      return await connect(line)
    } catch (error) {
      await retire(line)
      if (error instanceof BackendOpenError) throw error
      throw new BackendOpenError('protocol', !!line.input.fork, causeOf(error))
    }
  }

  function createLine(input: BotBackendInput, sink: BackendSink, id: string | undefined, worker?: WorkerInput): Line {
    if (disposed || input.bot.agent.kind !== 'codex') throw new BackendOpenError('config', false, 'No active Codex backend for this bot')
    if (!options.spawn) throw new BackendOpenError('no-factory', false, 'Codex needs ctx.subprocess.spawn')
    const line: Line = {
      input, sink, id, completed: id !== undefined, ...(worker ? { worker } : {}), disposed: false, busy: false,
      session: {
        async deliver(turn, signal) {
          if (line.busy || line.disposed) throw new TurnFailed('Codex session is busy or disposed')
          line.busy = true
          line.cancelled = undefined
          const abort = () => { void line.session.cancel(String(signal.reason ?? 'cancelled')) }
          signal.addEventListener('abort', abort, { once: true })
          try {
            if (signal.aborted) abort()
            check(line)
            if (!line.client) await connect(line)
            check(line)
            const text = await line.client!.run(turn.body, turn.operationId)
            check(line)
            line.completed = true
            outputs.set(turn.operationId, text)
            if (outputs.size > 100) outputs.delete(outputs.keys().next().value!)
            return { text }
          } catch (error) {
            if (error instanceof TurnFailed && !line.id) throw error
            check(line)
            throw error instanceof TurnFailed ? error : new TurnFailed(causeOf(error))
          } finally {
            signal.removeEventListener('abort', abort)
            await line.client?.close()
            line.client = undefined
            line.busy = false
            if (input.fork) await retire(line)
          }
        },
        async cancel(reason) {
          line.cancelled = reason
          if (input.fork || worker) await retire(line)
          else await line.client?.close()
        },
      },
    }
    live.add(line)
    return line
  }

  const disposeMatching = async (match: (line: Line) => boolean) => {
    await Promise.all([...live].filter(match).map(retire))
  }
  return {
    async open(input, sink) {
      const key = sessionKey(input.bot.id, input.roomId)
      const trunk = trunks.get(key)
      if (trunk && !input.fork) {
        trunk.sink = sink
        return trunk.session
      }
      const id = trunk?.id ?? options.knownSession?.(input.bot.id, input.roomId)
      if (input.fork && !id) throw new BackendOpenError('protocol', true, 'Codex thread is not ready')
      const line = createLine(input, sink, id)
      if (input.fork) await openOnce(line)
      else trunks.set(key, line)
      return line.session
    },
    canFork: () => true,
    // L21: a thread without a rollout cannot be forked (the CLI answers `no rollout found`), so a trunk on its first turn
    // reads not ready and the second @ queues — instead of a refused fork that goes back to the queue as the trunk anyway.
    forkReady: (botId, roomId) => { const trunk = trunks.get(sessionKey(botId, roomId)); return trunk !== undefined && trunk.id !== undefined && trunk.completed },
    async openWorker(input, worker) {
      if (!worker.dispatchId) throw new BackendOpenError('config', false, 'Codex worker requires a dispatch id')
      const line = createLine(input, worker.sink, worker.resumeSessionId, worker)
      const { resumed } = await openOnce(line)
      const task = !resumed && worker.resumeSessionId ? worker.freshBrief ?? worker.task : worker.task
      const timer = setTimeout(() => { void line.session.cancel('worker timeout') }, options.workerRunMaxMs ?? LIMITS.workerRunMaxMs)
      const ended = line.client!.run(task, '').then(
        () => { if (!line.disposed) worker.sink.onStatus({ kind: 'idle' }) },
        error => { if (!line.disposed) worker.sink.onStatus({ kind: 'error', reason: causeOf(error) }) },
      ).finally(async () => {
        clearTimeout(timer)
        await retire(line)
      }).catch(error => log('codex.workerFailed', { botId: input.bot.id, reason: causeOf(error) }))
      return { cancel: line.session.cancel, ended }
    },
    async probeReply(_bot, opId) {
      const text = outputs.get(opId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },
    disposeRoom: (botId, roomId) => disposeMatching(l => !l.worker && l.input.bot.id === botId && l.input.roomId === roomId),
    disposeBot: botId => disposeMatching(l => l.input.bot.id === botId),
    async dispose() {
      disposed = true
      await disposeMatching(() => true)
      outputs.clear()
    },
  }
}
