/**
 * `BotBackend` adapter for Antigravity (`agy acp`) (design 016):
 * per-delivery subprocess lifecycle (`createAntigravityClient`), `(bot, room)` session persistence + cross-process
 * `session/fork`, worker dispatch with design 010 `resume` / `fresh` fallback, three-level permission settings
 * (`effectivePermission`), and turn question cards raised through the loopback HTTP MCP `room_ask_user` tool.
 */
import { mkdir } from 'node:fs/promises'
import type { EffectivePermission } from '../../../shared/domain/permissions.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import type { CliIdentity } from '../../cli/index.ts'
import { ROOM_ASK_USER_TOOL, type McpQuestionHandler, type McpQuestionRequest } from '../../cli/mcp.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed, type BackendSession, type BackendSink, type BotBackend,
  type BotBackendInput, type DisposableBackend, type ProbeReply, type QuestionOutcome, type SessionRecorder,
  type WorkerInput, type WorkerSession,
} from '../../ports.ts'
import { causeOf, type EnvSource, type Log, type SpawnIdentity, type SpawnLike } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import { buildAntigravityArgv, systemPromptAppendOf, type PathEnv } from './args.ts'
import { ANTIGRAVITY_CLIENT_LIMITS, createAntigravityClient, ExecutorInitError, type AntigravityClientLimits } from './client.ts'

export interface AntigravityBackendOptions {
  readonly itemsAutoCreate?: boolean | undefined
  readonly spawn?: SpawnLike | undefined
  readonly env?: EnvSource | undefined
  readonly pathEnv?: PathEnv | undefined
  /** Full loopback URL of `POST /dsh-bot-rooms/cli/mcp`; absent or empty → MCP server entry omitted (unit tests). */
  readonly mcpUrl?: (() => string | undefined) | undefined
  readonly issueToken?: ((identity: SpawnIdentity) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly readSoul: (botId: string) => Promise<string>
  readonly readMemory: (botId: string) => Promise<string>
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly effectivePermission?: ((botId: string, roomId: string | undefined) => EffectivePermission | undefined) | undefined
  readonly fallbackCwd?: ((bot: BotBackendInput['bot']) => string) | undefined
  readonly forwardStderr?: ((chunk: string) => void) | undefined
  readonly workerRunMaxMs?: number | undefined
  readonly limits?: Partial<AntigravityClientLimits> | undefined
  readonly log?: Log | undefined
}

export interface AntigravityBackend extends BotBackend, DisposableBackend {
  readonly askQuestion: McpQuestionHandler
}

type Client = ReturnType<typeof createAntigravityClient>

interface Line {
  readonly bot: BotBackendInput['bot']
  readonly roomId: string | undefined
  readonly fork: BotBackendInput['fork']
  readonly worker: WorkerInput | undefined
  cwd: string | undefined
  sink: BackendSink
  id: string | undefined
  readonly forkParentId: string | undefined
  /** True once this trunk has a completed turn (or a persisted `knownSession`), so a fork has real context to inherit. */
  completed: boolean
  client: Client | undefined
  turnOpId: string | undefined
  turnSignal: AbortSignal | undefined
  wakeBackoff: (() => void) | undefined
  busy: boolean
  cancelled: string | undefined
  disposed: boolean
  readonly session: BackendSession
}

export function createAntigravityBackend(options: AntigravityBackendOptions): AntigravityBackend {
  const log = options.log ?? (() => undefined)
  const openRetryDelaysMs = options.limits?.openRetryDelaysMs ?? ANTIGRAVITY_CLIENT_LIMITS.openRetryDelaysMs
  const trunks = new Map<string, Line>()
  const live = new Set<Line>()
  const activeQuestions = new Map<string, Line>()
  const outputs = new Map<string, string>()
  let disposed = false

  const questionKeyOf = (botId: string, roomId: string | undefined, forkOpId: string | undefined): string =>
    forkOpId !== undefined ? `fork:${forkOpId}` : `trunk:${sessionKey(botId, roomId)}`

  function safePermission(botId: string, roomId: string | undefined): EffectivePermission | undefined {
    try {
      return options.effectivePermission?.(botId, roomId)
    } catch (error) {
      log('antigravity.permissionFailed', { botId, roomId, reason: causeOf(error) })
      return undefined
    }
  }

  function check(line: Line): void {
    if (line.cancelled !== undefined || line.disposed || disposed) throw new TurnCancelled(line.cancelled ?? 'session closed')
  }

  async function retire(line: Line): Promise<void> {
    if (line.disposed) return
    line.disposed = true
    line.cancelled ??= 'session closed'
    line.wakeBackoff?.()
    live.delete(line)
    const key = sessionKey(line.bot.id, line.roomId)
    if (!line.fork && !line.worker && trunks.get(key) === line) trunks.delete(key)
    await line.client?.close()
    line.client = undefined
  }

  function waitBackoff(ms: number, line: Line, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted || line.cancelled !== undefined || line.disposed || disposed) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        if (line.wakeBackoff === done) line.wakeBackoff = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      line.wakeBackoff = done
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  async function connectWithRetry(line: Line, signal?: AbortSignal): Promise<{ readonly sessionId: string; readonly resumed: boolean }> {
    for (let attempt = 0; ; attempt += 1) {
      check(line)
      try {
        return await connect(line)
      } catch (error) {
        await line.client?.close().catch(() => undefined)
        line.client = undefined
        const canRetry = error instanceof BackendOpenError && error.retryable
          && attempt < openRetryDelaysMs.length && line.cancelled === undefined && !line.disposed && !disposed && !signal?.aborted
        if (!canRetry) throw error
        log('antigravity.openRetry', { botId: line.bot.id, roomId: line.roomId, attempt: attempt + 1, reason: error.message })
        await waitBackoff(openRetryDelaysMs[attempt]!, line, signal)
        check(line)
      }
    }
  }

  async function connect(line: Line): Promise<{ readonly sessionId: string; readonly resumed: boolean }> {
    const { bot, worker, fork } = line
    const effectiveRoomId = worker?.roomId ?? line.roomId
    if (!options.spawn) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
    if (bot.agent.kind !== 'antigravity') throw new BackendOpenError('config', false, `bot ${bot.id} is not an antigravity bot`)
    const cwd = worker?.worktreePath ?? line.cwd ?? options.fallbackCwd?.(bot)
    if (!cwd) throw new BackendOpenError('config', false, `bot ${bot.id} has no working directory and no fallback cwd is configured`)
    if (!worker && !line.cwd) {
      try {
        await mkdir(cwd, { recursive: true, mode: 0o700 })
      } catch (error) {
        throw new BackendOpenError('config', false, `working directory ${cwd}: ${causeOf(error)}`)
      }
    }
    const permission = safePermission(bot.id, effectiveRoomId)
    const { argv, dropped } = buildAntigravityArgv(bot.agent.command, bot.agent.args, permission, options.pathEnv)
    if (dropped.length > 0) log('antigravity.refusedFlagsDropped', { botId: bot.id, dropped })
    const rawMcpUrl = options.mcpUrl?.()
    const mcpUrl = rawMcpUrl && rawMcpUrl.length > 0 ? rawMcpUrl : undefined
    const identity: SpawnIdentity = {
      botId: bot.id,
      dispatchId: worker?.dispatchId,
      ...(effectiveRoomId === undefined ? {} : { roomId: effectiveRoomId }),
      ...(fork === undefined ? {} : { turnOpId: fork.turnOpId }),
    }
    const token = mcpUrl !== undefined ? options.issueToken?.(identity) : undefined
    const hasMcp = mcpUrl !== undefined && token !== undefined
    const [soul, memory] = worker ? ['', ''] : await Promise.all([options.readSoul(bot.id), options.readMemory(bot.id)])
    check(line)
    const baseEnv = typeof options.env === 'function' ? options.env() : options.env
    let child
    try {
      child = options.spawn({
        argv,
        cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2_000,
        ...(baseEnv === undefined ? {} : { env: baseEnv }),
      })
    } catch (error) {
      if (token !== undefined) options.revokeToken?.(token)
      throw new BackendOpenError('spawn', true, causeOf(error))
    }
    if (!child.stdin || !child.stdout) {
      void child.done.catch(() => undefined)
      child.terminate()
      if (token !== undefined) options.revokeToken?.(token)
      throw new BackendOpenError('spawn', false, 'subprocess implementation dropped a piped protocol stream')
    }
    const client = createAntigravityClient(child, {
      botId: bot.id,
      roomId: effectiveRoomId,
      dispatchId: worker?.dispatchId,
      cwd,
      systemPromptAppend: systemPromptAppendOf({
        botName: bot.name,
        soul,
        memory,
        isWorker: worker !== undefined,
        hasMcp,
        itemsAutoCreate: options.itemsAutoCreate,
      }),
      mcpUrl: hasMcp ? mcpUrl : undefined,
      token: hasMcp ? token : undefined,
      revokeToken: options.revokeToken,
      permission,
      isAllowed: options.isAllowed,
      sink: line.sink,
      forwardStderr: options.forwardStderr,
      limits: options.limits,
      log,
    })
    line.client = client
    const result = await client.open(line.id, fork !== undefined)
    check(line)
    line.id = result.sessionId
    line.completed ||= result.resumed
    if (worker) {
      try {
        worker.onSession?.({ mode: result.resumed ? 'resume' : 'fresh', sessionId: result.sessionId })
      } catch (error) {
        log('worker.sessionReportFailed', { botId: bot.id, dispatchId: worker.dispatchId, reason: causeOf(error) })
      }
    } else if (!fork) {
      try {
        await options.onSession?.(bot.id, line.roomId, result.sessionId)
      } catch (error) {
        line.id = undefined
        await client.close()
        line.client = undefined
        throw new TurnFailed(`the session could not be recorded: ${causeOf(error)}`)
      }
    }
    check(line)
    log('backend.open', { botId: bot.id, kind: 'antigravity', session: worker ? 'worker' : fork ? 'fork' : 'turn' })
    return result
  }

  function createLine(input: BotBackendInput, sink: BackendSink, knownId: string | undefined, worker?: WorkerInput): Line {
    const line: Line = {
      bot: input.bot,
      roomId: input.roomId,
      fork: input.fork,
      worker,
      cwd: input.cwd,
      sink,
      id: knownId,
      forkParentId: input.fork ? knownId : undefined,
      completed: knownId !== undefined,
      client: undefined,
      turnOpId: input.fork?.turnOpId,
      turnSignal: undefined,
      wakeBackoff: undefined,
      busy: false,
      cancelled: undefined,
      disposed: false,
      session: {
        async deliver(turn, signal) {
          if (line.busy || line.disposed || disposed) throw new TurnFailed('Antigravity session is busy or disposed')
          line.busy = true
          line.cancelled = undefined
          line.turnOpId = turn.operationId
          line.turnSignal = signal
          const onAbort = (): void => { void line.session.cancel(causeOf(signal.reason ?? 'cancelled')) }
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
          const qKey = questionKeyOf(line.bot.id, line.roomId, line.fork?.turnOpId)
          activeQuestions.set(qKey, line)
          try {
            const hadCompleted = line.completed
            let text = ''
            for (let attempt = 0; ; attempt += 1) {
              check(line)
              if (!line.client) await connectWithRetry(line, signal)
              check(line)
              try {
                text = await line.client!.run(turn.body, turn.operationId, signal)
                break
              } catch (error) {
                const canRetry = error instanceof ExecutorInitError
                  && attempt < openRetryDelaysMs.length && line.cancelled === undefined && !line.disposed && !disposed && !signal.aborted
                if (!canRetry) throw error
                await line.client?.close().catch(() => undefined)
                line.client = undefined
                if (line.fork) line.id = line.forkParentId
                else if (!hadCompleted) line.id = undefined
                log('antigravity.executorRetry', { botId: line.bot.id, roomId: line.roomId, attempt: attempt + 1, reason: error.reason })
                await waitBackoff(openRetryDelaysMs[attempt]!, line, signal)
                check(line)
              }
            }
            check(line)
            line.completed = true
            if (outputs.size >= LIMITS.globalPendingTurnsMax) outputs.delete(outputs.keys().next().value as string)
            outputs.set(turn.operationId, text)
            return { text }
          } finally {
            activeQuestions.delete(qKey)
            signal.removeEventListener('abort', onAbort)
            line.turnSignal = undefined
            await line.client?.close()
            line.client = undefined
            line.busy = false
            if (line.fork) await retire(line)
          }
        },
        async cancel(cause) {
          line.cancelled = cause
          line.wakeBackoff?.()
          line.client?.cancel(cause)
          if (line.fork || line.worker) await retire(line)
          else {
            await line.client?.close()
            line.client = undefined
          }
        },
      },
    }
    live.add(line)
    return line
  }

  async function askQuestion(identity: CliIdentity, req: McpQuestionRequest): Promise<QuestionOutcome | undefined> {
    if (identity.dispatchId !== undefined) return undefined
    const qKey = questionKeyOf(identity.botId, identity.roomId, identity.turnOpId)
    const line = activeQuestions.get(qKey)
    if (!line || !line.busy || !line.turnOpId || !line.sink.onQuestion) return undefined
    const signal = line.turnSignal
    if (signal?.aborted) return { kind: 'denied', message: 'the turn ended before the room answered' }
    const aborted = new Promise<QuestionOutcome>((resolve) => {
      signal?.addEventListener('abort', () => {
        resolve({ kind: 'denied', message: 'the turn ended before the room answered' })
      }, { once: true })
    })
    return Promise.race([
      line.sink.onQuestion({
        callId: req.callId,
        toolName: ROOM_ASK_USER_TOOL,
        title: req.title,
        questions: req.questions,
        turnOpId: line.turnOpId,
      }),
      aborted,
    ])
  }

  const disposeMatching = async (match: (line: Line) => boolean): Promise<void> => {
    await Promise.all([...live].filter(match).map((line) => retire(line)))
  }

  return {
    askQuestion,
    async open(input, sink): Promise<BackendSession> {
      if (!options.spawn) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
      if (input.bot.agent.kind !== 'antigravity') throw new BackendOpenError('config', false, `bot ${input.bot.id} is not an antigravity bot`)
      const cwd = input.cwd ?? options.fallbackCwd?.(input.bot)
      if (!cwd) throw new BackendOpenError('config', false, `bot ${input.bot.id} has no working directory and no fallback cwd is configured`)
      const key = sessionKey(input.bot.id, input.roomId)
      const trunk = trunks.get(key)
      if (trunk && !input.fork) {
        trunk.cwd = input.cwd
        trunk.sink = sink
        return trunk.session
      }
      const knownId = trunk?.id ?? options.knownSession?.(input.bot.id, input.roomId)
      if (input.fork && !knownId) throw new BackendOpenError('protocol', true, 'Antigravity trunk session is not ready to fork')
      const line = createLine(input, sink, knownId)
      if (input.fork) {
        try {
          await connectWithRetry(line)
        } catch (error) {
          await retire(line)
          throw error
        }
      } else {
        trunks.set(key, line)
      }
      return line.session
    },

    canFork: () => true,
    forkReady: (botId, roomId) => {
      const trunk = trunks.get(sessionKey(botId, roomId))
      return trunk !== undefined && trunk.id !== undefined && trunk.completed
    },

    async openWorker(input, worker): Promise<WorkerSession> {
      if (!options.spawn) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
      if (input.bot.agent.kind !== 'antigravity') throw new BackendOpenError('config', false, `bot ${input.bot.id} is not an antigravity bot`)
      if (!worker.dispatchId) throw new BackendOpenError('config', false, 'Antigravity worker requires a dispatch id')
      const line = createLine(input, worker.sink, worker.resumeSessionId, worker)
      let opened: { readonly sessionId: string; readonly resumed: boolean }
      try {
        opened = await connectWithRetry(line)
      } catch (error) {
        await retire(line)
        throw error
      }
      const taskTextFor = (resumed: boolean): string =>
        !resumed && worker.resumeSessionId !== undefined ? (worker.freshBrief ?? worker.task) : worker.task
      const controller = new AbortController()
      const workerRunMaxMs = options.workerRunMaxMs ?? LIMITS.workerRunMaxMs
      const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(workerRunMaxMs)} ms`)) }, workerRunMaxMs)
      timer.unref?.()
      const runWorker = async (): Promise<void> => {
        let currentOpened = opened
        for (let attempt = 0; ; attempt += 1) {
          try {
            await line.client!.run(taskTextFor(currentOpened.resumed), '', controller.signal)
            return
          } catch (error) {
            const canRetry = error instanceof ExecutorInitError
              && attempt < openRetryDelaysMs.length && line.cancelled === undefined && !line.disposed && !disposed && !controller.signal.aborted
            if (!canRetry) throw error
            await line.client?.close().catch(() => undefined)
            line.client = undefined
            line.id = worker.resumeSessionId
            log('antigravity.executorRetry', { botId: line.bot.id, dispatchId: worker.dispatchId, attempt: attempt + 1, reason: error.reason })
            await waitBackoff(openRetryDelaysMs[attempt]!, line, controller.signal)
            check(line)
            currentOpened = await connectWithRetry(line, controller.signal)
          }
        }
      }
      const ended = runWorker()
        .then(
          () => { if (!line.disposed && !controller.signal.aborted) worker.sink.onStatus({ kind: 'idle' }) },
          (error: unknown) => {
            if (!line.disposed && !(error instanceof TurnCancelled) && !controller.signal.aborted) {
              worker.sink.onStatus({ kind: 'error', reason: causeOf(error) })
            }
          },
        )
        .finally(async () => {
          clearTimeout(timer)
          await retire(line)
        })
        .catch((error: unknown) => { log('antigravity.workerFailed', { botId: input.bot.id, reason: causeOf(error) }) })
      return {
        async cancel(cause) {
          clearTimeout(timer)
          controller.abort(cause)
          await line.session.cancel(cause)
          await ended
        },
        ended,
      }
    },

    async probeReply(_bot, operationId): Promise<ProbeReply> {
      const text = outputs.get(operationId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },

    disposeRoom: (botId, roomId) => disposeMatching((line) => !line.worker && line.bot.id === botId && line.roomId === roomId),
    disposeBot: (botId) => disposeMatching((line) => line.bot.id === botId),
    async dispose() {
      disposed = true
      await disposeMatching(() => true)
      activeQuestions.clear()
      outputs.clear()
    },
  }
}
