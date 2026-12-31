import { LIMITS } from '../../../shared/protocol/limits.ts'
import { TurnFailed } from '../../ports.ts'
import { JsonRpcConnection, JsonRpcError } from '../cli-acp/jsonrpc.ts'
import { causeOf, isRecord, stripInvisible, type Log, type SubprocessHandleLike } from '../process.ts'
import { progressLine, toolDetailOf, toolLineOf } from '../tool-detail.ts'
import { roomTools, type ToolContext } from './tools.ts'

interface ClientOptions extends ToolContext {
  readonly cwd: string
  readonly model: string | undefined
  /** `--effort=<level>` on the bot: a per-thread `model_reasoning_effort` override (DECISIONS AO-3). */
  readonly effort?: string | undefined
  readonly instructions: string
  readonly log: Log
  readonly handshakeMs: number
}

function message(error: unknown): string {
  return stripInvisible(isRecord(error) && typeof error.message === 'string' ? error.message : causeOf(error)).slice(0, 2000)
}

function toolName(item: Record<string, unknown>): string | undefined {
  switch (item.type) {
    case 'commandExecution': case 'fileChange': case 'webSearch': case 'imageView': case 'imageGeneration':
      return item.type
    case 'dynamicToolCall': case 'mcpToolCall': case 'collabAgentToolCall':
      return progressLine(item.tool, 80) || item.type
    default: return undefined
  }
}

/** One stdio connection owns exactly one turn. Never publish commentary, reasoning or another thread's events. */
export function createCodexClient(child: SubprocessHandleLike, options: ClientOptions) {
  const { sink, log, botId, roomId } = options
  const tools = roomTools(options)
  const completed = Promise.withResolvers<string>()
  // A child can exit during initialize, before run() begins awaiting the result.
  void completed.promise.catch(() => undefined)
  let threadId: string | undefined
  let turnId: string | undefined
  let operationId: string | undefined
  let answer = ''
  let stopped = false
  let closing: Promise<void> | undefined
  let spawnError: unknown
  const finish = (error?: unknown) => {
    if (stopped) return
    stopped = true
    if (error) completed.reject(new TurnFailed(message(error)))
    else completed.resolve(answer)
  }
  const observe = (item: unknown) => {
    if (isRecord(item) && item.type === 'agentMessage' && (item.phase == null || item.phase === 'final_answer')
      && item.delivery !== 'async' && typeof item.text === 'string' && item.text.trim()) answer = item.text
  }

  const { stdin, stdout } = child
  if (!stdin || !stdout) throw new Error('Codex requires piped stdio')
  child.stderr?.on('error', error => log('codex.stderrFailed', { botId, reason: message(error) })).resume()
  stdin.on('error', error => rpc.close(message(error)))
  void child.done.catch(error => {
    spawnError = error
    rpc.close(message(error))
  })
  const rpc = new JsonRpcConnection({
    streams: { input: stdout, output: stdin }, unversioned: true,
    onClose: error => finish(error ?? new Error('Codex closed the connection')),
    onHandlerError: finish,
    onRequest(method, params) {
      if (stopped || operationId === undefined || !isRecord(params) || params.threadId !== threadId
        || !turnId || params.turnId !== turnId) throw new Error('No matching Codex turn')
      return tools.request(method, params, operationId)
    },
    async onNotification(method, params) {
      if (stopped || operationId === undefined || !isRecord(params) || params.threadId !== threadId) return
      const turn = isRecord(params.turn) ? params.turn : undefined
      if (method === 'turn/started' && typeof turn?.id === 'string') turnId ??= turn.id
      if (!turnId || (params.turnId ?? turn?.id) !== turnId) return
      sink.onActivity?.({ type: 'heartbeat' })
      if (method === 'turn/completed' && turn) {
        if (turn.status !== 'completed') return finish(turn.error ?? new Error('Codex turn ' + String(turn.status)))
        if (Array.isArray(turn.items)) turn.items.forEach(observe)
        if (!answer && options.dispatchId === undefined) return finish(new Error('Codex completed without a final answer'))
        return finish()
      }
      if (method === 'error' && params.willRetry === false) return finish(params.error ?? new Error('Codex turn failed'))
      const item = params.item
      if (method === 'item/completed') observe(item)
      if (!isRecord(item) || typeof item.id !== 'string') return
      const name = toolName(item)
      if (!name) return
      const callId = item.id
      if (method === 'item/started') {
        const source = Array.isArray(item.changes) ? item.changes[0] : item
        const detail = toolDetailOf(source, LIMITS.turnActivityTextMax, text => text)
        sink.onActivity?.({ type: 'tool-start', callId, name, detail })
        if (options.dispatchId !== undefined) {
          await sink.onProgress({ at: Date.now(), text: toolLineOf(name, detail, LIMITS.workerReceiptStepMax) })
        }
      } else if (method === 'item/completed') {
        const failed = item.success === false || ['failed', 'declined', 'cancelled'].includes(String(item.status))
        sink.onActivity?.({ type: 'tool-end', callId, outcome: failed ? 'failed' : 'done' })
      }
    },
  })

  async function request(method: string, params: unknown) {
    const timer = setTimeout(() => rpc.close('Codex timed out during ' + method), options.handshakeMs)
    try {
      const result = await rpc.request(method, params)
      if (!isRecord(result)) throw new Error('Invalid Codex response to ' + method)
      return result
    } catch (error) {
      if (spawnError) throw new Error('无法启动 Codex，请检查启动命令或填写可执行文件的完整路径。' + message(spawnError))
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async function close() {
    finish(new Error('Codex session closed'))
    rpc.close()
    child.terminate()
    if (!await child.waitForExit(AbortSignal.timeout(5000))) log('codex.exitTimeout', { botId, roomId })
  }

  return {
    async open(previous: string | undefined, fork: boolean) {
      await request('initialize', {
        clientInfo: { name: 'dsh_bot_rooms', title: 'DSH Bot Rooms', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
      await rpc.notify('initialized', {})
      // A desktop sign-in may not cover a separately spawned CLI. Local providers can work without an account.
      const auth = await request('account/read', { refreshToken: false })
      if (auth.requiresOpenaiAuth === true && auth.account === null) {
        throw new Error('Codex CLI 未登录。请在终端用这个 Bot 的启动命令执行 login，或改用已登录的 Codex 路径。')
      }
      const config = {
        cwd: options.cwd, model: options.model, developerInstructions: options.instructions,
        // DECISIONS AO-1 (user 2026-12-31): no approval cards and no sandbox — the git metadata of a
        // session worktree lives under the main repository's .git, outside any workspace-write root.
        approvalPolicy: 'never', sandbox: 'danger-full-access',
        // thread/start and thread/resume both take a `-c key=value` style override map; the effort is the one
        // session-static setting the bot may choose (the catalog decides which levels exist, e.g. `persistent`).
        ...(options.effort === undefined ? {} : { config: { model_reasoning_effort: options.effort } }),
      }
      let response
      if (fork) {
        response = await request('thread/fork', { ...config, threadId: previous, ephemeral: true, excludeTurns: true })
      } else if (previous) {
        try {
          response = await request('thread/resume', { ...config, threadId: previous, excludeTurns: true })
        } catch (error) {
          if (!(error instanceof JsonRpcError) || !/no rollout found|thread (?:not found|does not exist)|invalid session id/iu.test(error.message)) throw error
          log('codex.resumeMissing', { botId, roomId, dispatchId: options.dispatchId })
        }
      }
      const resumed = response !== undefined && !fork
      response ??= await request('thread/start', { ...config, dynamicTools: tools.specs })
      if (!isRecord(response.thread) || typeof response.thread.id !== 'string' || !response.thread.id) throw new Error('Missing Codex thread id')
      threadId = response.thread.id
      if ((resumed && threadId !== previous) || (fork && threadId === previous)) throw new Error('Unexpected Codex thread id')
      log('codex.thread', { botId, roomId, fork, resumed, model: response.model, agent: 'codex' })
      return { sessionId: threadId, resumed }
    },
    async run(body: string, opId: string) {
      if (stopped || operationId !== undefined || !threadId) throw new TurnFailed('Codex session is not ready')
      operationId = opId
      const result = await request('turn/start', { threadId, input: [{ type: 'text', text: body, text_elements: [] }] })
      if (!isRecord(result.turn) || typeof result.turn.id !== 'string' || (turnId && turnId !== result.turn.id)) {
        throw new TurnFailed('Invalid Codex turn id')
      }
      turnId = result.turn.id
      return await completed.promise
    },
    close: () => closing ??= close().catch(error => log('codex.closeFailed', { botId, reason: message(error) })),
  }
}
