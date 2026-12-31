/**
 * Per-delivery `agy acp` stdio client (design 016 §3 / §4):
 * one OS process owns one delivery (trunk turn, fork turn, or worker run), mounts the session-scoped loopback HTTP MCP
 * server with a header-only token (never in `process.env`), applies `_meta.antigravity.systemPrompt.append` and
 * `session/set_mode`, routes `session/update` and `session/request_permission`, and closes the session + process on exit.
 */
import type { EffectivePermission } from '../../../shared/domain/permissions.ts'
import { CLI_TOKEN_HEADER } from '../../../shared/protocol/cli.ts'
import type { ApprovalOutcome } from '../../../shared/protocol/enums.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import { isBuiltInRoomMcpTool, MCP_BOT_SERVER_NAME, MCP_WORKER_SERVER_NAME } from '../../cli/mcp.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed, type BackendSink, type TurnActivityEvent,
} from '../../ports.ts'
import {
  ACP_METHODS, ACP_PROTOCOL_VERSION, activityEventsOf, agentErrorDetail, contentText, isStopReason,
  parsePermission, permissionVerdict, progressOf,
} from '../cli-acp/index.ts'
import { ConnectionClosed, JsonRpcConnection, JsonRpcError } from '../cli-acp/jsonrpc.ts'
import { causeOf, isRecord, redactor, stripInvisible, tapStderr, type Log, type SubprocessHandleLike, type SubprocessOutcomeLike } from '../process.ts'
import { toolDetailOf } from '../tool-detail.ts'
import { acpModeForPermission, allowRuleMatches, executorFailureOf, modelsUnavailableIn } from './args.ts'

const AUTH_REQUIRED_CODE = -32000

/** Executor failed to construct before any LLM/tool work ran; safe for the backend to respawn and retry. */
export class ExecutorInitError extends TurnFailed {}

export interface AntigravityClientLimits {
  readonly handshakeTimeoutMs: number
  readonly cancelGraceMs: number
  readonly eofGraceMs: number
  readonly terminateGraceMs: number
  readonly closeSessionTimeoutMs: number
  readonly stderrTailMaxChars: number
  readonly openRetryDelaysMs: readonly number[]
}

export const ANTIGRAVITY_CLIENT_LIMITS: AntigravityClientLimits = {
  handshakeTimeoutMs: 30_000,
  cancelGraceMs: 3_000,
  eofGraceMs: 4_000,
  terminateGraceMs: 2_000,
  closeSessionTimeoutMs: 2_000,
  stderrTailMaxChars: 4_096,
  openRetryDelaysMs: [1_000, 2_000],
}

export interface AntigravityClientOptions {
  readonly botId: string
  readonly roomId: string | undefined
  readonly dispatchId: string | undefined
  readonly cwd: string
  readonly systemPromptAppend: string
  readonly mcpUrl: string | undefined
  readonly token: string | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  readonly permission: EffectivePermission | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  readonly sink: BackendSink
  readonly forwardStderr?: ((chunk: string) => void) | undefined
  readonly limits?: Partial<AntigravityClientLimits> | undefined
  readonly log: Log
}

function mcpCallTarget(raw: unknown): { readonly serverName: string; readonly toolName: string } | undefined {
  if (!isRecord(raw)) return undefined
  const src = isRecord(raw.args) ? raw.args : isRecord(raw.rawInput) ? raw.rawInput : undefined
  if (!src) return undefined
  const serverName = src.ServerName
  const toolName = src.ToolName
  if (typeof serverName !== 'string' || serverName.length === 0 || typeof toolName !== 'string' || toolName.length === 0) return undefined
  return { serverName, toolName }
}

function availableModeIdsOf(sessionRes: unknown): ReadonlySet<string> | undefined {
  if (!isRecord(sessionRes) || !isRecord(sessionRes.modes) || !Array.isArray(sessionRes.modes.availableModes)) return undefined
  const ids = sessionRes.modes.availableModes
    .filter(isRecord)
    .map((entry) => entry.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  return new Set(ids)
}

export function createAntigravityClient(child: SubprocessHandleLike, options: AntigravityClientOptions) {
  const limits: AntigravityClientLimits = { ...ANTIGRAVITY_CLIENT_LIMITS, ...options.limits }
  const isWorker = options.dispatchId !== undefined
  const redact = redactor(options.token)
  let exit: SubprocessOutcomeLike | undefined
  const exited = child.done.then((outcome) => { exit = outcome }, () => undefined)
  const stderrTap = tapStderr(child, {
    maxChars: limits.stderrTailMaxChars,
    redact,
    forward: options.forwardStderr,
    onError: (error) => { options.log('backend.stderrFailed', { botId: options.botId, reason: redact(causeOf(error)) }) },
  })

  let sessionId = ''
  let closeCapable = false
  let turnOpId = ''
  let output = ''
  let hadTurnWork = false
  let inflight: AbortController | undefined
  let promptSettled: Promise<void> | undefined
  let closing: Promise<void> | undefined

  function reportActivity(event: TurnActivityEvent): void {
    try {
      options.sink.onActivity?.(event)
    } catch (error) {
      options.log('backend.activitySinkFailed', { botId: options.botId, kind: 'antigravity', reason: causeOf(error) })
    }
  }

  const conn = new JsonRpcConnection({
    streams: { input: child.stdout!, output: child.stdin! },
    onBadFrame: (error) => { options.log('backend.badFrame', { botId: options.botId, kind: 'antigravity', message: error.message }) },
    onHandlerError: (error) => { options.log('antigravity.handlerFailed', { botId: options.botId, reason: causeOf(error) }) },
    onClose: (error) => {
      inflight?.abort(new TurnFailed(`Antigravity ACP connection closed: ${error === undefined ? 'stream ended' : error.message}`))
    },
    async onNotification(method, params) {
      if (method !== ACP_METHODS.sessionUpdate) return
      if (!isRecord(params) || !isRecord(params.update)) return
      if (sessionId.length > 0 && typeof params.sessionId === 'string' && params.sessionId !== sessionId) return
      const update = params.update
      if (!isWorker) {
        for (const event of activityEventsOf(update, redact)) reportActivity(event)
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
        || update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'plan') {
        hadTurnWork = true
      }
      if (update.sessionUpdate === 'agent_message_chunk') {
        output += contentText(update.content)
        return
      }
      const text = progressOf(update)
      if (text !== undefined) await options.sink.onProgress({ at: Date.now(), text: redact(text) })
    },
    async onRequest(method, params) {
      if (method !== ACP_METHODS.requestPermission) throw new JsonRpcError(-32601, `unsupported client request ${method}`, undefined)
      const request = parsePermission(params)
      if (request === null) throw new JsonRpcError(-32602, 'malformed session/request_permission', undefined)
      const controller = inflight
      if (closing !== undefined || controller === undefined) return { outcome: { outcome: 'cancelled' as const } }
      const rawToolCall = isRecord(params) ? params.toolCall : undefined
      const mcpTarget = request.toolName === 'call_mcp_tool' ? mcpCallTarget(rawToolCall) : undefined
      if (mcpTarget !== undefined && isBuiltInRoomMcpTool(mcpTarget.serverName, mcpTarget.toolName, isWorker)) {
        return permissionVerdict('allowed-once', request.options)
      }
      const effectiveToolName = mcpTarget !== undefined ? `mcp:${mcpTarget.serverName}/${mcpTarget.toolName}` : request.toolName
      const detail = isRecord(rawToolCall) ? toolDetailOf(rawToolCall.rawInput ?? rawToolCall.args, LIMITS.turnActivityTextMax, redact) : ''
      const allowRules = options.permission?.kind === 'settings' ? options.permission.allow : undefined
      if (options.isAllowed?.(options.botId, effectiveToolName) === true || allowRuleMatches(allowRules, effectiveToolName, detail || request.title)) {
        return permissionVerdict('allowed-once', request.options)
      }
      if (options.permission?.kind === 'settings' && options.permission.mode === 'dontAsk') {
        return permissionVerdict('rejected', request.options)
      }
      const cancelled = new Promise<ApprovalOutcome>((resolve) => {
        controller.signal.addEventListener('abort', () => { resolve('cancelled') }, { once: true })
      })
      const reason = request.title === undefined ? (detail.length > 0 ? detail : undefined) : stripInvisible(redact(request.title))
      let outcome: ApprovalOutcome
      try {
        outcome = await Promise.race([
          options.sink.onApproval({
            callId: request.toolCallId, toolName: effectiveToolName, turnOpId,
            ...(options.dispatchId === undefined ? {} : { dispatchId: options.dispatchId }),
            ...(reason === undefined ? {} : { reason }),
          }),
          cancelled,
        ])
      } catch {
        outcome = 'unavailable'
      }
      if (controller.signal.aborted) return { outcome: { outcome: 'cancelled' as const } }
      return permissionVerdict(outcome, request.options)
    },
  })

  async function withTimeout<T>(work: Promise<T>, what: string, ms = limits.handshakeTimeoutMs): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new BackendOpenError('protocol', true, `${what} timed out after ${String(ms)} ms`)) }, ms)
      timer.unref?.()
    })
    try {
      return await Promise.race([work, timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  function isAuthRequired(error: unknown): boolean {
    if (!(error instanceof JsonRpcError)) return false
    if (error.code === AUTH_REQUIRED_CODE) return true
    const detail = agentErrorDetail(error.data) ?? ''
    return /authentication required/iu.test(`${error.message} ${detail}`)
  }

  function diagnosticsSuffix(): string {
    const exitText = exit === undefined
      ? ''
      : `; agent exited with ${[exit.exitCode === null ? undefined : `code ${String(exit.exitCode)}`, exit.signal === null ? undefined : `signal ${exit.signal}`].filter(Boolean).join(', ') || 'unknown status'}`
    const stderr = redact(stderrTap.tail()).trim()
    return `${exitText}${stderr.length === 0 ? '' : `: ${stderr}`}`
  }

  function formatOpenError(error: unknown, stage: string): BackendOpenError {
    if (error instanceof BackendOpenError) return error
    if (isAuthRequired(error)) {
      options.log('backend.authRequired', { botId: options.botId, kind: 'antigravity', stage })
      return new BackendOpenError('config', false, 'Antigravity CLI is not signed in: run `agy` or `agy acp --login` in a terminal first')
    }
    if (error instanceof ConnectionClosed) return new BackendOpenError('protocol', false, `${stage}: ${error.message}${diagnosticsSuffix()}`)
    if (error instanceof JsonRpcError) {
      const detail = agentErrorDetail(error.data)
      return new BackendOpenError('config', false, `${stage}: agent error ${String(error.code)}: ${error.message}${detail === undefined ? '' : ` (${detail})`}${diagnosticsSuffix()}`)
    }
    return new BackendOpenError('protocol', false, `${stage}: ${causeOf(error)}${diagnosticsSuffix()}`)
  }

  return {
    async open(knownId: string | undefined, isFork: boolean): Promise<{ readonly sessionId: string; readonly resumed: boolean }> {
      try {
        const init = await withTimeout(conn.request<{
          readonly protocolVersion?: unknown
          readonly agentCapabilities?: Record<string, unknown>
        }>(ACP_METHODS.initialize, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'dsh-bot-rooms', version: '0.1.0' },
        }), 'initialize')
        const version = init?.protocolVersion
        if (typeof version !== 'number' || version > ACP_PROTOCOL_VERSION) {
          throw new BackendOpenError('protocol', false, `unsupported ACP protocol version ${JSON.stringify(version ?? null)}`)
        }
        const caps = init.agentCapabilities ?? {}
        const sessionCaps = isRecord(caps.sessionCapabilities) ? caps.sessionCapabilities : {}
        closeCapable = sessionCaps.close === true || isRecord(sessionCaps.close)
        const mcpServers = options.mcpUrl !== undefined && options.token !== undefined
          ? [{
              type: 'http',
              name: isWorker ? MCP_WORKER_SERVER_NAME : MCP_BOT_SERVER_NAME,
              url: options.mcpUrl,
              headers: [{ name: CLI_TOKEN_HEADER, value: options.token }],
            }]
          : []
        const baseParams = {
          cwd: options.cwd,
          mcpServers,
          ...(options.systemPromptAppend.length === 0 ? {} : { _meta: { antigravity: { systemPrompt: { append: options.systemPromptAppend } } } }),
        }
        let sessionRes: unknown
        let resumed = false
        if (isFork) {
          if (!knownId) throw new BackendOpenError('protocol', true, 'Antigravity trunk session is not ready to fork')
          if (!(sessionCaps.fork === true || isRecord(sessionCaps.fork))) {
            throw new BackendOpenError('config', false, 'the Antigravity ACP server did not advertise session/fork')
          }
          try {
            sessionRes = await withTimeout(conn.request(ACP_METHODS.sessionFork, { ...baseParams, sessionId: knownId }), 'session/fork')
          } catch (error) {
            if (isAuthRequired(error)) throw formatOpenError(error, 'session/fork')
            const formatted = formatOpenError(error, 'session/fork')
            throw new BackendOpenError(formatted.kind, !(error instanceof JsonRpcError && error.code === -32601), formatted.message)
          }
        } else {
          if (knownId !== undefined && isRecord(sessionCaps.resume)) {
            try {
              sessionRes = await withTimeout(conn.request(ACP_METHODS.sessionResume, { ...baseParams, sessionId: knownId }), 'session/resume')
              resumed = true
            } catch (error) {
              if (isAuthRequired(error) || (error instanceof BackendOpenError && error.retryable && !isWorker)) throw error
              options.log('backend.sessionResumeFailed', { botId: options.botId, kind: 'antigravity', reason: causeOf(error) })
            }
          }
          if (sessionRes === undefined && knownId !== undefined && caps.loadSession === true) {
            try {
              sessionRes = await withTimeout(conn.request(ACP_METHODS.sessionLoad, { ...baseParams, sessionId: knownId }), 'session/load')
              resumed = true
            } catch (error) {
              if (isAuthRequired(error) || (error instanceof BackendOpenError && error.retryable && !isWorker)) throw error
              options.log('backend.sessionReloadFailed', { botId: options.botId, kind: 'antigravity', reason: causeOf(error) })
            }
          }
          if (sessionRes === undefined) {
            sessionRes = await withTimeout(conn.request(ACP_METHODS.sessionNew, baseParams), 'session/new')
          }
        }
        const returnedId = isRecord(sessionRes) && typeof sessionRes.sessionId === 'string' ? sessionRes.sessionId : ''
        const id = returnedId.length > 0 ? returnedId : (resumed && knownId !== undefined ? knownId : '')
        if (id.length === 0) throw new BackendOpenError('protocol', false, 'Antigravity ACP server returned no sessionId')
        if (modelsUnavailableIn(sessionRes)) {
          throw new BackendOpenError('protocol', true, 'Antigravity ACP server did not load available models (transient upstream/proxy failure)')
        }
        sessionId = id
        const desiredMode = options.permission?.kind === 'settings' ? acpModeForPermission(options.permission.mode) : undefined
        if (desiredMode !== undefined) {
          const available = availableModeIdsOf(sessionRes)
          if (available !== undefined && !available.has(desiredMode)) {
            options.log('antigravity.setModeSkipped', { botId: options.botId, mode: desiredMode, reason: 'not in availableModes' })
          } else {
            await withTimeout(conn.request('session/set_mode', { sessionId, modeId: desiredMode }), 'session/set_mode').catch((error: unknown) => {
              // PI-4: a permission setting must never fail the turn on its own.
              options.log('antigravity.setModeSkipped', { botId: options.botId, mode: desiredMode, reason: causeOf(error) })
            })
          }
        }
        return { sessionId, resumed }
      } catch (error) {
        await this.close()
        await Promise.race([Promise.all([exited, stderrTap.closed]), new Promise<void>((r) => { const t = setTimeout(r, 1_000); t.unref?.() })])
        throw formatOpenError(error, 'open')
      }
    },

    async run(text: string, opId: string, signal: AbortSignal): Promise<string> {
      if (closing !== undefined || conn.isClosed) throw new TurnFailed('the Antigravity ACP process is closed')
      turnOpId = opId
      output = ''
      hadTurnWork = false
      const controller = new AbortController()
      inflight = controller
      const settled = Promise.withResolvers<void>()
      promptSettled = settled.promise
      const onAbort = (): void => { controller.abort(signal.reason) }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      const interrupted = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => {
          const reason: unknown = controller.signal.reason
          if (reason instanceof TurnFailed) {
            reject(reason)
            return
          }
          void conn.notify(ACP_METHODS.sessionCancel, { sessionId }).catch(() => undefined)
          reject(new TurnCancelled(causeOf(reason)))
        }, { once: true })
      })
      void interrupted.catch(() => undefined)
      const req = conn.request<{ readonly stopReason?: unknown }>(ACP_METHODS.sessionPrompt, {
        sessionId, prompt: [{ type: 'text', text }],
      })
      void req.then(() => { settled.resolve() }, () => { settled.resolve() })
      try {
        const result = await Promise.race([req, interrupted])
        const stopReason = result?.stopReason
        if (!isStopReason(stopReason)) throw new TurnFailed(`Antigravity ACP stopped with unknown reason ${JSON.stringify(stopReason ?? null)}`)
        if (stopReason === 'cancelled') throw new TurnCancelled('cancelled by the agent')
        if (stopReason !== 'end_turn') {
          throw new TurnFailed(`Antigravity ACP stopped with '${stopReason}'${output.length > 0 ? ` (partial reply: ${output.slice(0, 200)})` : ''}`)
        }
        const execFailure = executorFailureOf(output)
        if (execFailure !== undefined) {
          throw hadTurnWork ? new TurnFailed(execFailure) : new ExecutorInitError(execFailure)
        }
        if (!isWorker && output.trim().length === 0) throw new TurnFailed('Antigravity finished its turn without a text reply')
        return output
      } catch (error) {
        if (controller.signal.aborted) {
          await Promise.race([promptSettled, new Promise<void>((r) => { const t = setTimeout(r, limits.cancelGraceMs); t.unref?.() })])
          return interrupted
        }
        if (error instanceof ConnectionClosed) throw new TurnFailed(`Antigravity ACP connection closed: ${error.message}${diagnosticsSuffix()}`)
        if (error instanceof JsonRpcError) {
          const detail = agentErrorDetail(error.data)
          throw new TurnFailed(`Antigravity prompt failed (${String(error.code)}): ${error.message}${detail === undefined ? '' : ` (${detail})`}`)
        }
        throw error
      } finally {
        signal.removeEventListener('abort', onAbort)
        settled.resolve()
        inflight = undefined
      }
    },

    cancel(cause: string): void {
      inflight?.abort(cause)
    },

    async close(): Promise<void> {
      if (closing !== undefined) return closing
      closing = (async () => {
        inflight?.abort('session closed')
        if (sessionId.length > 0 && closeCapable && !conn.isClosed) {
          await withTimeout(conn.request('session/close', { sessionId }), 'session/close', limits.closeSessionTimeoutMs).catch((error: unknown) => {
            options.log('backend.sessionCloseFailed', { botId: options.botId, sessionId, reason: causeOf(error) })
          })
        }
        if (options.token !== undefined) {
          try { options.revokeToken?.(options.token) } catch (error) { options.log('backend.tokenRevokeFailed', { botId: options.botId, reason: causeOf(error) }) }
        }
        conn.close('delivery finished')
        child.stdin?.end()
        const exitedCleanly = await child.waitForExit(AbortSignal.timeout(limits.eofGraceMs)).catch(() => false)
        if (!exitedCleanly) {
          try { child.terminate() } catch { /* ignore */ }
          await child.waitForExit(AbortSignal.timeout(limits.terminateGraceMs)).catch(() => undefined)
        }
      })()
      return closing
    },
  }
}
