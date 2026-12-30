/**
 * `BotBackend` adapter for an external CLI agent over ACP (design 3.5 column `cli-acp`, ADR-4 /
 * ADR-13; A5 F5–F9). One child process per bot: `ctx.subprocess.spawn` (`dsh/packages/subprocess/
 * subprocess/src/index.ts:160`, handle `types.ts:169-196`) with a credential-scrubbed env plus our
 * explicit `DSH_BOT_ROOMS_*` entries; handshake `initialize` → (`authenticate`) → `session/load` |
 * `session/resume` | `session/new`; one `session/prompt` per turn; `session/update` chunks become
 * the reply text and `BackendSink.onProgress`, and on a turn session the activity signals of
 * design 008 (`BackendSink.onActivity`); `session/request_permission` is answered by the
 * human through `sink.onApproval` (I19 — the Promise turns holds), never by a policy here.
 *
 * ACP has no system-prompt entry point: the persona (SOUL) is written at the head of every turn
 * (R11) and the memory file when it changed since the last turn.
 *
 * Forks (design 011, 分歧八): `open({ fork })` asks `session/fork` for the trunk's session on the trunk's own connection — one process,
 * a second session with its own sink, output and in-flight prompt (`Live.kind === 'fork'`, the `forks` table by session id); every
 * `session/update` and `session/request_permission` is routed by the session it names (`route`). `canFork` is the agent's
 * `sessionCapabilities.fork` advertisement, known once it answered `initialize`; a fork is left in the agent's process after its turn
 * (ACP has no `session/close`) and is aborted with its trunk by the dispose paths (`abortForksOf`).
 */
import { mkdir } from 'node:fs/promises'
import type { ApprovalOutcome } from '../../../shared/protocol/enums.ts'
import { CLI_ENV } from '../../../shared/protocol/cli.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import type { Bot } from '../../../shared/domain/types.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BackendStatus, type BotBackend, type BotBackendInput, type ProbeReply, type SessionRecorder, type TurnActivityEvent, type TurnInput, type TurnOutput, type WorkerSession,
} from '../../ports.ts'
import { cliSection } from '../cli-prompt.ts'
import { causeOf, isRecord, redactor, spawnEnvOf, stripInvisible, tapStderr, toError, type EnvSource, type Log, type SpawnIdentity, type SpawnLike, type SubprocessHandleLike, type SubprocessOutcomeLike } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import { toolDetailOf } from '../tool-detail.ts'
import { ConnectionClosed, JsonRpcConnection, JsonRpcError } from './jsonrpc.ts'

// The process seam is shared with `backends/claude-stream-json` (`backends/process.ts`); re-exported here so the existing importers keep their path.
export type { EnvSource, Log, SpawnLike, SubprocessHandleLike, SubprocessOutcomeLike, SubprocessSpecLike } from '../process.ts'
export { cliSection } from '../cli-prompt.ts'

/** `PROTOCOL_VERSION` of `@agentclientprotocol/sdk` 1.4.0 (`dist/schema/index.js:51`). */
export const ACP_PROTOCOL_VERSION = 1

export const ACP_METHODS = {
  initialize: 'initialize',
  authenticate: 'authenticate',
  sessionNew: 'session/new',
  sessionLoad: 'session/load',
  sessionResume: 'session/resume',
  /** Design 011 F7 / 分歧八: a second session on the same connection, inheriting the named one — advertised as `sessionCapabilities.fork`. */
  sessionFork: 'session/fork',
  sessionPrompt: 'session/prompt',
  sessionCancel: 'session/cancel',
  sessionUpdate: 'session/update',
  requestPermission: 'session/request_permission',
} as const

export interface CliAcpLimits {
  /** Idle dispose of a bot's process (the bot's FIFO is checked first). */
  readonly idleDisposeMs: number
  /** Re-check interval when the idle dispose was skipped because work is pending. */
  readonly idleRecheckMs: number
  /** Per phase of the handshake. */
  readonly handshakeTimeoutMs: number
  /** How long a cancelled prompt may take to acknowledge before the process is terminated. */
  readonly cancelGraceMs: number
  /** stdin EOF grace before SIGTERM escalation (`subagent-acp/src/run.ts:192-212`). */
  readonly eofGraceMs: number
  readonly terminateGraceMs: number
  /** 3.4 BackendSink row: `onStatus` errors per window before the turn fails and the process closes. */
  readonly statusErrorMaxPerMinute: number
  readonly statusErrorWindowMs: number
  /** How much of the child's stderr is kept for a failure reason. */
  readonly stderrTailMaxChars: number
  readonly workerRunMaxMs: number
}

export const CLI_ACP_LIMITS: CliAcpLimits = {
  idleDisposeMs: 30 * 60_000,
  idleRecheckMs: 60_000,
  handshakeTimeoutMs: 30_000,
  cancelGraceMs: 3_000,
  eofGraceMs: 6_000,
  terminateGraceMs: 3_000,
  statusErrorMaxPerMinute: LIMITS.sinkStatusErrorMaxPerMinute,
  statusErrorWindowMs: 60_000,
  stderrTailMaxChars: 4_096,
  workerRunMaxMs: LIMITS.workerRunMaxMs,
}

export interface CliAcpBackendOptions {
  readonly itemsAutoCreate?: boolean | undefined
  /** `ctx.subprocess.spawn`; undefined → every open fails `BackendOpenError('no-factory')`. */
  readonly spawn?: SpawnLike | undefined
  /**
   * Explicit env merged after the seam's scrub: `DSH_BOT_ROOMS_TOKEN`, `…_CLI_URL`, `…_CLI`.
   * A function is read at every spawn (the webserver origin is unknown before it listens).
   */
  readonly env?: EnvSource | undefined
  readonly readSoul: (botId: string) => Promise<string>
  readonly readMemory: (botId: string) => Promise<string>
  /** Last session id of the bot (`backends` table, weak): `session/load` / `session/resume` before `session/new`. */
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  /** Whether the bot has queued or running turns; an idle dispose is postponed while true. */
  readonly hasPending?: ((botId: string, roomId: string | undefined) => boolean) | undefined
  /** cwd for a bot without working dirs (never the home directory, R6); a bot without one and without a cwd fails `BackendOpenError('config')`. */
  readonly fallbackCwd?: ((bot: Bot) => string) | undefined
  /**
   * Mints the CLI token of one subprocess, bound to the bot session / worker dispatch it is spawned
   * for (`host/cli` `CliIdentityRegistry`); the token replaces any `[CLI_ENV.token]` of `env`. The
   * matching `revokeToken` runs at teardown. Absent → the env's token is passed through (tests).
   */
  readonly issueToken?: ((identity: SpawnIdentity) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  /** Absolute path of the `bot-rooms` CLI script told to the agent; omitted from prompts when absent. */
  readonly cliPath?: string | undefined
  /** Receives the child's stderr (piped and redacted per line); default `process.stderr.write`. */
  readonly forwardStderr?: ((chunk: string) => void) | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly log?: Log | undefined
  readonly limits?: Partial<CliAcpLimits> | undefined
}

export interface CliAcpBackend extends BotBackend {
  /** Plugin unload: every bot process and worker goes through the teardown ladder; failures aggregate. */
  dispose(): Promise<void>
  /** Design 002 S4 (`bot.remove`): the bot's session process and its workers go through the teardown ladder (tokens revoked, idle timer cleared); never throws. */
  disposeBot(botId: string): Promise<void>
}

interface PermissionOption {
  readonly optionId: string
  readonly kind: string
}

export interface PermissionParams {
  readonly toolCallId: string
  readonly toolName: string
  readonly title: string | undefined
  readonly options: readonly PermissionOption[]
}

export type PermissionVerdict =
  | { readonly outcome: { readonly outcome: 'cancelled' } }
  | { readonly outcome: { readonly outcome: 'selected'; readonly optionId: string } }

/** `fork` (design 011): a second session on a turn session's own connection — it owns no process, so `teardown` only forgets it. */
type LiveKind = 'turn' | 'worker' | 'fork'

interface Live {
  readonly kind: LiveKind
  readonly botId: string
  /** The room of a turn session (design 003 N2); a worker has none. */
  readonly roomId: string | undefined
  readonly child: SubprocessHandleLike
  readonly conn: JsonRpcConnection
  sessionId: string
  /** Design 011 F7: the agent advertised `sessionCapabilities.fork` on `initialize` — only then is `session/fork` ever asked. */
  forkCapable: boolean
  readonly cwd: string
  sink: BackendSink
  /** operationId of the in-flight turn ('' for workers). */
  turnOpId: string
  output: string
  lastMemory: string
  /** Abort = the in-flight prompt must end: `TurnFailed` (F5 / error budget / timeout) or a cancel cause string. */
  inflight: AbortController | undefined
  /** Settles when the in-flight prompt request settles (any way). */
  promptSettled: Promise<void> | undefined
  crash: Error | undefined
  idleTimer: ReturnType<typeof setTimeout> | undefined
  readonly statusErrors: number[]
  /** The subprocess token this process was given (revoked at teardown); undefined when none was minted. */
  token: string | undefined
  disposed: boolean
}

const CANCELLED: PermissionVerdict = { outcome: { outcome: 'cancelled' } }

function pickOption(options: readonly PermissionOption[], kinds: readonly string[]): string | undefined {
  for (const kind of kinds) {
    const option = options.find((candidate) => candidate.kind === kind)
    if (option !== undefined) return option.optionId
  }
  return undefined
}

/**
 * Human outcome → ACP option. `allowed-once` picks `allow_once` before `allow_always`; `rejected`
 * and `unavailable` (F8: the tool is refused, fail-closed) pick `reject_once` before `reject_always`
 * so the agent can continue another way; `cancelled` (F9: the turn ended) cancels, as does a
 * refusal when the agent offered no reject option.
 */
export function permissionVerdict(outcome: ApprovalOutcome, options: readonly PermissionOption[]): PermissionVerdict {
  const optionId = outcome === 'allowed-once'
    ? pickOption(options, ['allow_once', 'allow_always'])
    : outcome === 'rejected' || outcome === 'unavailable' ? pickOption(options, ['reject_once', 'reject_always']) : undefined
  return optionId === undefined ? CANCELLED : { outcome: { outcome: 'selected', optionId } }
}

/** Strict read of `session/request_permission` params (schema `RequestPermissionRequest`); null = malformed. */
export function parsePermission(params: unknown): PermissionParams | null {
  if (!isRecord(params) || !isRecord(params.toolCall) || !Array.isArray(params.options)) return null
  const toolCall = params.toolCall
  const toolCallId = toolCall.toolCallId
  if (typeof toolCallId !== 'string' || toolCallId.length === 0) return null
  const options: PermissionOption[] = []
  for (const option of params.options) {
    if (!isRecord(option) || typeof option.optionId !== 'string' || typeof option.kind !== 'string') return null
    options.push({ optionId: option.optionId, kind: option.kind })
  }
  const title = typeof toolCall.title === 'string' ? toolCall.title : undefined
  const toolName = typeof toolCall.name === 'string' && toolCall.name.length > 0
    ? toolCall.name
    : typeof toolCall.kind === 'string' ? toolCall.kind : 'other'
  return { toolCallId, toolName, title, options }
}

/** The agent's own explanation inside a JSON-RPC error's `data` (`data.details` / `data.message`, or a string `data`), cut and stripped of control characters; undefined when there is none. */
export const AGENT_ERROR_DETAIL_MAX_CHARS = 400
export function agentErrorDetail(data: unknown): string | undefined {
  const raw = typeof data === 'string' ? data
    : isRecord(data) && typeof data.details === 'string' ? data.details
    : isRecord(data) && typeof data.message === 'string' ? data.message : ''
  // Same stripping as an approval card: a bidi override must not reorder the agent's explanation.
  const flat = stripInvisible(raw).trim()
  if (flat.length === 0) return undefined
  return flat.length <= AGENT_ERROR_DETAIL_MAX_CHARS ? flat : `${flat.slice(0, AGENT_ERROR_DETAIL_MAX_CHARS - 1)}…`
}

export type StopReason = 'end_turn' | 'max_tokens' | 'refusal' | 'cancelled' | 'max_turn_requests'

export function isStopReason(value: unknown): value is StopReason {
  return value === 'end_turn' || value === 'max_tokens' || value === 'refusal' || value === 'cancelled' || value === 'max_turn_requests'
}

/** Text of a streamed content block; non-text blocks contribute nothing (`run.ts:249-251`). */
export function contentText(content: unknown): string {
  if (!isRecord(content)) return ''
  return content.type === 'text' && typeof content.text === 'string' ? content.text : ''
}

/** One `session/update` → a progress line, or undefined for updates the sink does not care about. */
export function progressOf(update: Record<string, unknown>): string | undefined {
  switch (update.sessionUpdate) {
    case 'agent_thought_chunk':
      return contentText(update.content).trim() || undefined
    case 'tool_call': {
      const title = toolTitleOf(update)
      return `tool: ${title.length > 0 ? title : String(update.kind ?? 'other')}`
    }
    case 'tool_call_update': {
      const status = update.status
      return status === 'completed' || status === 'failed' ? `tool ${status}` : undefined
    }
    case 'plan': {
      const entries = Array.isArray(update.entries) ? update.entries.filter(isRecord) : []
      const titles = entries.map((entry) => (typeof entry.content === 'string' ? entry.content : '')).filter((text) => text.length > 0)
      return titles.length === 0 ? undefined : `plan: ${titles.join(' · ')}`
    }
    default:
      return undefined
  }
}

/** The title a `tool_call` update names its tool by: `title`, else `name`, else '' (the progress line and the activity line agree on it). */
function toolTitleOf(update: Record<string, unknown>): string {
  return typeof update.title === 'string' ? update.title : typeof update.name === 'string' ? update.name : ''
}

/**
 * Design 008 §4.1 ① / F5: the activity signals one `session/update` raises on a turn session. Every update is a
 * heartbeat (an `agent_message_chunk` included — it is output even though it makes no progress line); a `tool_call`
 * opens a line with its `rawInput`'s recognisable field; a completed or failed `tool_call_update` closes it by
 * `toolCallId`. The ACP child holds a minted CLI token (`spawnEnvOf`), so the agent-authored `title` and the
 * detail go through the caller's whole-token redact first, like stream-json's texts.
 */
export function activityEventsOf(update: Record<string, unknown>, redact: (text: string) => string = (text) => text): TurnActivityEvent[] {
  const heartbeat: TurnActivityEvent = { type: 'heartbeat' }
  if (update.sessionUpdate === 'tool_call') {
    const title = redact(toolTitleOf(update))
    const detail = toolDetailOf(update.rawInput, LIMITS.turnActivityTextMax, redact)
    return [heartbeat, {
      type: 'tool-start', callId: typeof update.toolCallId === 'string' ? update.toolCallId : '', name: title.length > 0 ? title : String(update.kind ?? 'other'),
      ...(detail.length === 0 ? {} : { detail }),
    }]
  }
  if (update.sessionUpdate === 'tool_call_update') {
    const status = update.status
    if (status !== 'completed' && status !== 'failed') return [heartbeat]
    return [heartbeat, { type: 'tool-end', callId: typeof update.toolCallId === 'string' ? update.toolCallId : '', outcome: status === 'failed' ? 'failed' : 'done' }]
  }
  return [heartbeat]
}

/** Persona at the head of every turn (R11), memory when it changed, CLI reach, then the turn body. */
export function composeTurnPrompt(parts: { readonly soul: string; readonly memory: string | undefined; readonly cli: string | undefined; readonly body: string }): string {
  const sections: string[] = []
  if (parts.soul.trim().length > 0) sections.push(parts.soul.trim())
  if (parts.memory !== undefined && parts.memory.trim().length > 0) {
    sections.push(`## Persistent memory (MEMORY.md — change it only through the bot-rooms CLI)\n${parts.memory.trim()}`)
  }
  if (parts.cli !== undefined) sections.push(parts.cli)
  sections.push(parts.body)
  return sections.join('\n\n---\n\n')
}

export function workerPrompt(parts: { readonly botName: string; readonly task: string; readonly cliPath: string | undefined; readonly dispatchId: string | undefined }): string {
  const cli = parts.cliPath === undefined || parts.dispatchId === undefined
    ? ''
    : [
        `Report each step with: node "${parts.cliPath}" progress --dispatch-id ${parts.dispatchId} --text "<step>"`,
        `When finished (or failed) report exactly once with: node "${parts.cliPath}" worker-done --dispatch-id ${parts.dispatchId} --subject "<summary>" --body "<details>" [--outcome failed]`,
      ].join('\n')
  return [
    `You are a dispatched worker of bot "${parts.botName}". Work only inside the current working directory (a git worktree prepared for this task).`,
    ...(cli.length === 0 ? [] : [cli]),
    `## Task\n${parts.task}`,
  ].join('\n\n')
}

export function createCliAcpBackend(options: CliAcpBackendOptions): CliAcpBackend {
  const limits: CliAcpLimits = { ...CLI_ACP_LIMITS, ...options.limits }
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))
  const log = options.log ?? (() => undefined)
  const bots = new Map<string, Live>()
  const workers = new Set<Live>()
  /** Design 011 分歧八: the forks by their session id — the key the connection's notifications and permission requests name. */
  const forks = new Map<string, Live>()
  const outputs = new Map<string, string>()
  const cliSections = new Map<string, string>()
  const spawnEnv = (identity: SpawnIdentity): { readonly env: Readonly<Record<string, string>>; readonly token: string | undefined } =>
    spawnEnvOf(options.env, CLI_ENV, identity, options.issueToken)
  const revoke = (token: string | undefined): void => {
    if (token !== undefined) options.revokeToken?.(token)
  }

  const cliFor = (botId: string): string | undefined => {
    if (options.cliPath === undefined) return undefined
    let section = cliSections.get(botId)
    if (section === undefined) {
      section = cliSection(botId, options.cliPath, options.itemsAutoCreate)
      cliSections.set(botId, section)
    }
    return section
  }

  /* ------------------------------------------------------------------ teardown ladder */

  async function teardown(target: Live): Promise<Error[]> {
    if (target.disposed) return []
    // Design 011: a fork owns no process, connection or token — ending it is forgetting it; the trunk's teardown closes what it shares.
    if (target.kind === 'fork') {
      forks.delete(target.sessionId)
      target.disposed = true
      if (target.inflight !== undefined) target.inflight.abort('session closed')
      return []
    }
    target.disposed = true
    if (target.idleTimer !== undefined) clearTimeout(target.idleTimer)
    target.idleTimer = undefined
    // A worker runs under its bot's id: closing the worker must not drop the bot's own session from the
    // table, or nothing but the idle timer would ever close that process (and never, while a turn is pending).
    const key = sessionKey(target.botId, target.roomId)
    if (bots.get(key) === target) bots.delete(key)
    workers.delete(target)
    const failures: Error[] = []
    // The process is gone: its CLI token must not outlive it. A failing registry is reported, never a
    // reason to leave the child alive (everything after this line is what ends it).
    try {
      revoke(target.token)
    } catch (error) {
      failures.push(toError(error))
    }
    target.conn.close('process disposed')
    // stdin EOF is the child's window to flush and reap its own descendants (run.ts:192-212).
    target.child.stdin?.end()
    let exited = false
    try {
      exited = await target.child.waitForExit(AbortSignal.timeout(limits.eofGraceMs))
    } catch (error) {
      failures.push(toError(error))
    }
    if (!exited) {
      try {
        target.child.terminate()
      } catch (error) {
        failures.push(toError(error))
      }
      try {
        await target.child.waitForExit(AbortSignal.timeout(limits.terminateGraceMs))
      } catch (error) {
        failures.push(toError(error))
      }
    }
    log('backend.closed', { botId: target.botId, roomId: target.roomId, kind: target.kind, clean: failures.length === 0 })
    return failures
  }

  async function teardownLogging(target: Live): Promise<void> {
    for (const failure of await teardown(target)) log('backend.teardownFailed', { botId: target.botId, reason: String(failure) })
  }

  /**
   * F5: the process is gone / unusable — end the in-flight prompt with `reason`. An in-flight prompt
   * disposes the process on its own way out (so its `TurnFailed` is what the turn reports); an idle
   * one is disposed here.
   */
  async function failLive(target: Live, reason: TurnFailed): Promise<void> {
    target.crash ??= reason
    if (target.inflight !== undefined) {
      target.inflight.abort(reason)
      return
    }
    await teardownLogging(target)
  }

  /* ------------------------------------------------------------------ error budget (3.4 BackendSink row) */

  function countStatusError(target: Live, error: unknown): void {
    const at = now()
    target.statusErrors.push(at)
    const since = at - limits.statusErrorWindowMs
    while (target.statusErrors.length > 0 && (target.statusErrors[0] as number) < since) target.statusErrors.shift()
    try {
      target.sink.onStatus({ kind: 'error', reason: causeOf(error) })
    } catch (sinkError) {
      log('backend.statusSinkFailed', { botId: target.botId, reason: causeOf(sinkError) })
    }
    if (target.statusErrors.length < limits.statusErrorMaxPerMinute) return
    const reason = new TurnFailed(`ACP backend error budget exceeded (${String(target.statusErrors.length)} errors in ${String(limits.statusErrorWindowMs)} ms)`)
    log('backend.errorBudget', { botId: target.botId, kind: target.kind, count: target.statusErrors.length })
    void failLive(target, reason)
  }

  /* ------------------------------------------------------------------ idle dispose */

  function scheduleIdle(target: Live, delay = limits.idleDisposeMs): void {
    if (target.disposed || target.kind !== 'turn') return
    if (target.idleTimer !== undefined) clearTimeout(target.idleTimer)
    const timer = setTimeout(() => {
      target.idleTimer = undefined
      if (target.disposed) return
      // Only this room's turns keep this session alive (design 003 N2): a turn in another room is that room's session.
      if (target.inflight !== undefined || options.hasPending?.(target.botId, target.roomId) === true) {
        scheduleIdle(target, limits.idleRecheckMs)
        return
      }
      log('backend.idleDispose', { botId: target.botId, roomId: target.roomId })
      void teardownLogging(target)
    }, delay)
    timer.unref?.()
    target.idleTimer = timer
  }

  /* ------------------------------------------------------------------ ACP messages from the agent */

  /** Design 008 K4: `onActivity` is synchronous and must not throw; a sink is still the host's guest, so its failure is logged, never the turn's. */
  function reportActivity(target: Live, event: TurnActivityEvent): void {
    try {
      target.sink.onActivity?.(event)
    } catch (error) {
      log('backend.activitySinkFailed', { botId: target.botId, kind: target.kind, reason: causeOf(error) })
    }
  }

  /**
   * Design 011 分歧八: one process, several sessions — a message belongs to the session it names: the Live the connection was opened for
   * (trunk or worker), or one of that Live's forks. Anything else (a session this host never opened) is ignored / fails closed.
   */
  const route = (target: Live, sessionId: unknown): Live | undefined => {
    if (sessionId === undefined || sessionId === target.sessionId) return target
    const fork = typeof sessionId === 'string' ? forks.get(sessionId) : undefined
    return fork !== undefined && fork.conn === target.conn ? fork : undefined
  }

  async function onNotification(target: Live, method: string, params: unknown): Promise<void> {
    if (method !== ACP_METHODS.sessionUpdate) return
    if (!isRecord(params) || !isRecord(params.update)) throw new Error('malformed session/update: params.update missing')
    const owner = route(target, params.sessionId)
    if (owner === undefined) return
    const update = params.update
    // Turn sessions (and their forks) only: a worker sink has no activity channel (design 008 F13), and the update path is shared.
    if (owner.kind === 'turn' || owner.kind === 'fork') {
      for (const event of activityEventsOf(update, redactor(owner.token))) reportActivity(owner, event)
    }
    if (update.sessionUpdate === 'agent_message_chunk') {
      owner.output += contentText(update.content)
      return
    }
    const text = progressOf(update)
    if (text === undefined) return
    await owner.sink.onProgress({ at: now(), text })
  }

  async function onRequest(target: Live, method: string, params: unknown): Promise<PermissionVerdict> {
    // We advertise no fs / terminal capabilities (the child self-serves); anything but a permission request is method-not-found.
    if (method !== ACP_METHODS.requestPermission) throw new JsonRpcError(-32601, `unsupported client request ${method}`, undefined)
    const request = parsePermission(params)
    if (request === null) throw new JsonRpcError(-32602, 'malformed session/request_permission', undefined)
    // Design 011 N6: a fork's permission request is raised on the fork's own sink and in-flight turn.
    const owner = route(target, isRecord(params) ? params.sessionId : undefined) ?? target
    const controller = owner.inflight
    // F8: no live turn / worker owns the request → fail closed, never a default allow.
    if (owner.disposed || controller === undefined) return CANCELLED
    if (options.isAllowed?.(owner.botId, request.toolName) === true) return permissionVerdict('allowed-once', request.options)
    const cancelled = new Promise<ApprovalOutcome>((resolve) => {
      controller.signal.addEventListener('abort', () => { resolve('cancelled') }, { once: true })
    })
    let outcome: ApprovalOutcome
    try {
      // I19: the Promise turns holds — the human decides through `approval.decide` → `turns.resolveApproval`.
      outcome = await Promise.race([
        owner.sink.onApproval({
          callId: request.toolCallId, toolName: request.toolName, turnOpId: owner.turnOpId,
          ...(request.title === undefined ? {} : { reason: request.title }),
        }),
        cancelled,
      ])
    } catch (error) {
      countStatusError(owner, error)
      outcome = 'unavailable'
    }
    // ACP: a pending permission request is answered `cancelled` once the prompt turn was cancelled.
    if (controller.signal.aborted) return CANCELLED
    return permissionVerdict(outcome, request.options)
  }

  /* ------------------------------------------------------------------ start (spawn + handshake) */

  interface OpenDiagnostics {
    readonly exit: SubprocessOutcomeLike | undefined
    /** Already redacted and trimmed. */
    readonly stderr: string
  }

  /** `; agent exited with code 3` / `; agent exited with signal SIGTERM`, plus the child's stderr tail when it wrote one. */
  function openDiagnosticsSuffix(diagnostics: OpenDiagnostics | undefined): string {
    if (diagnostics === undefined) return ''
    let exit = ''
    if (diagnostics.exit !== undefined) {
      const parts = [
        diagnostics.exit.exitCode === null ? undefined : `code ${String(diagnostics.exit.exitCode)}`,
        diagnostics.exit.signal === null ? undefined : `signal ${diagnostics.exit.signal}`,
      ].filter((part): part is string => part !== undefined)
      exit = `; agent exited with ${parts.length === 0 ? 'unknown status' : parts.join(', ')}`
    }
    return `${exit}${diagnostics.stderr.length === 0 ? '' : `: ${diagnostics.stderr}`}`
  }

  function openError(error: unknown, stage: 'spawn' | 'initialize' | 'authenticate' | 'session' | 'session/fork', diagnostics?: OpenDiagnostics): BackendOpenError {
    if (error instanceof BackendOpenError) return error
    if (error instanceof ConnectionClosed) return new BackendOpenError('protocol', false, `${stage}: ${error.message}${openDiagnosticsSuffix(diagnostics)}`)
    if (error instanceof JsonRpcError) {
      // The agent's own explanation often rides in `error.data` (a real `ws acp` answers `authenticate` with -32603 "Internal error" and
      // `data.details: "Authentication not implemented"`); without it the room only learns "Internal error".
      const detail = agentErrorDetail(error.data)
      return new BackendOpenError('config', false, `${stage}: agent error ${String(error.code)}: ${error.message}${detail === undefined ? '' : ` (${detail})`}${openDiagnosticsSuffix(diagnostics)}`)
    }
    return new BackendOpenError('protocol', false, `${stage}: ${causeOf(error)}${openDiagnosticsSuffix(diagnostics)}`)
  }

  /** Resolves when `work` settles or after `ms`, whichever comes first; the timer is cleared so a fast failure leaves nothing behind. */
  async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); timer.unref?.() })])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  async function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new BackendOpenError('protocol', true, `${what} timed out after ${String(limits.handshakeTimeoutMs)} ms`)) }, limits.handshakeTimeoutMs)
      timer.unref?.()
    })
    try {
      return await Promise.race([work, timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  function extractSessionId(response: unknown): string {
    const id = isRecord(response) ? response.sessionId : undefined
    if (typeof id !== 'string' || id.length === 0) throw new BackendOpenError('protocol', false, 'ACP agent published without a session id')
    return id
  }

  /**
   * `resumeSessionId` (design 010 R2): a worker's previous round's session — the load → resume → new chain below answers it, and the
   * id the chain ends on (`target.sessionId`) tells the caller whether the resume took. A turn reads its own through `knownSession`.
   */
  async function start(input: BotBackendInput, kind: LiveKind, cwd: string, spawned: { readonly env: Readonly<Record<string, string>>; readonly token: string | undefined }, resumeSessionId?: string | undefined): Promise<Live> {
    const bot = input.bot
    if (bot.agent.kind !== 'cli-acp') throw new BackendOpenError('config', false, `bot ${bot.id} is not a cli-acp bot`)
    if (options.spawn === undefined) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
    if (bot.agent.command.trim().length === 0) throw new BackendOpenError('config', false, `bot ${bot.id} has an empty cli-acp command`)
    try {
      await mkdir(cwd, { recursive: true })
    } catch (error) {
      throw new BackendOpenError('config', false, `working directory ${cwd}: ${causeOf(error)}`)
    }
    let child: SubprocessHandleLike
    try {
      child = options.spawn({ argv: [bot.agent.command, ...bot.agent.args], cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: limits.terminateGraceMs, env: spawned.env })
    } catch (error) {
      revoke(spawned.token)
      throw new BackendOpenError('spawn', true, causeOf(error))
    }
    // stderr carries the reason a child died during the opening handshake; redact with the same token the env holds.
    const redact = redactor(spawned.token ?? spawned.env[CLI_ENV.token])
    let exit: SubprocessOutcomeLike | undefined
    // A clean exit must never surface as an unhandled rejection; the connection observes the stream end and the open's
    // failure reads the outcome below.
    const exited = child.done.then((outcome) => { exit = outcome }, () => undefined)
    const stderrTap = tapStderr(child, {
      maxChars: limits.stderrTailMaxChars,
      redact,
      forward: options.forwardStderr,
      onError: (error) => { log('backend.stderrFailed', { botId: bot.id, reason: redact(causeOf(error)) }) },
    })
    if (child.stdin === undefined || child.stdout === undefined) {
      child.terminate()
      revoke(spawned.token)
      throw new BackendOpenError('spawn', false, 'subprocess implementation dropped a piped protocol stream')
    }
    let target: Live
    const conn = new JsonRpcConnection({
      streams: { input: child.stdout, output: child.stdin },
      onNotification: (method, params) => onNotification(target, method, params),
      onRequest: (method, params) => onRequest(target, method, params),
      onHandlerError: (error) => { countStatusError(target, error) },
      onBadFrame: (error) => { log('backend.badFrame', { botId: bot.id, message: error.message }) },
      onClose: (error) => {
        void failLive(target, new TurnFailed(`ACP connection closed: ${error === undefined ? 'stream ended' : error.message}`))
      },
    })
    target = {
      kind, botId: bot.id, roomId: kind === 'turn' ? input.roomId : undefined, child, conn, sessionId: '', forkCapable: false, cwd,
      sink: { onStatus: () => undefined, onApproval: () => Promise.resolve('unavailable' as const), onProgress: () => Promise.resolve() },
      turnOpId: '', output: '', lastMemory: '', inflight: undefined, promptSettled: undefined, crash: undefined, idleTimer: undefined, statusErrors: [], token: spawned.token, disposed: false,
    }
    try {
      const initialized = await withTimeout(conn.request<{
        readonly protocolVersion?: unknown
        readonly authMethods?: unknown
        readonly agentCapabilities?: Record<string, unknown>
      }>(ACP_METHODS.initialize, {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'dsh-bot-rooms', version: '0.1.0' },
      }), 'initialize')
      const version = initialized?.protocolVersion
      if (typeof version !== 'number' || version > ACP_PROTOCOL_VERSION) {
        throw new BackendOpenError('protocol', false, `unsupported ACP protocol version ${JSON.stringify(version ?? null)}`)
      }
      const authMethods = Array.isArray(initialized.authMethods) ? initialized.authMethods.filter(isRecord) : []
      // A terminal auth method needs a TTY we do not have; an agent method is a request the agent answers itself.
      const agentMethod = authMethods.find((method) => method.type !== 'terminal' && typeof method.id === 'string')
      if (agentMethod !== undefined && typeof agentMethod.id === 'string') {
        try {
          await withTimeout(conn.request(ACP_METHODS.authenticate, { methodId: agentMethod.id }), 'authenticate')
        } catch (error) {
          throw openError(error, 'authenticate')
        }
      }
      const caps = initialized.agentCapabilities ?? {}
      const sessionCaps = isRecord(caps.sessionCapabilities) ? caps.sessionCapabilities : {}
      // Design 011 F7: the fork capability is only known once the agent answered `initialize` (a session on a process whose answer said
      // nothing about it never forks — `canFork` stays false and the trigger queues as before the design).
      target.forkCapable = sessionCaps.fork === true || isRecord(sessionCaps.fork)
      const known = kind === 'turn' ? options.knownSession?.(bot.id, input.roomId) : resumeSessionId
      const sessionParams = { cwd, mcpServers: [] }
      let sessionId: string | undefined
      // A retryable open error here is a timeout. On the turn path it is what the retries re-open on; on the worker path it is
      // one unanswered request on a live process (the connection keeps draining), so the chain goes on to the next step and the
      // round falls back to `session/new` with the pointer brief (design 010 L29 / L34) instead of failing open.
      const rethrow = (error: unknown): boolean => error instanceof BackendOpenError && error.retryable && kind === 'turn'
      if (known !== undefined && caps.loadSession === true) {
        try {
          sessionId = extractSessionId(await withTimeout(conn.request(ACP_METHODS.sessionLoad, { ...sessionParams, sessionId: known }), 'session/load'))
        } catch (error) {
          if (rethrow(error)) throw error
          log('backend.sessionReloadFailed', { botId: bot.id, reason: causeOf(error) })
        }
      }
      if (sessionId === undefined && known !== undefined && isRecord(sessionCaps.resume)) {
        try {
          sessionId = extractSessionId(await withTimeout(conn.request(ACP_METHODS.sessionResume, { ...sessionParams, sessionId: known }), 'session/resume'))
        } catch (error) {
          if (rethrow(error)) throw error
          log('backend.sessionResumeFailed', { botId: bot.id, reason: causeOf(error) })
        }
      }
      target.sessionId = sessionId ?? extractSessionId(await withTimeout(conn.request(ACP_METHODS.sessionNew, sessionParams), 'session/new'))
    } catch (error) {
      // F4: a failed handshake (spawn, timeout, bad version, rejected session) closes the session —
      // through the one teardown ladder (stdin EOF → terminate), which is what sets `disposed`.
      // Pre-setting the flag here made `teardown` a no-op and leaked the child (design 4.3 "崩溃").
      for (const failure of await teardown(target)) log('backend.teardownFailed', { botId: bot.id, reason: String(failure) })
      // A peer that closed stdout may still be exiting and flushing its last stderr line: wait boundedly for both before
      // composing the reason, so an open failure names the exit status and the (redacted) stderr tail.
      await waitAtMost(Promise.all([exited, stderrTap.closed]), limits.eofGraceMs + limits.terminateGraceMs)
      const stderr = redact(stderrTap.tail()).trim()
      throw openError(error, 'session', exit === undefined && stderr.length === 0 ? undefined : { exit, stderr })
    }
    log('backend.open', { botId: bot.id, kind: 'cli-acp', session: kind })
    return target
  }

  /* ------------------------------------------------------------------ prompt */

  /** `session/cancel`, then a bounded wait for the agent to acknowledge; a silent child is terminated (F5). */
  async function cancelPrompt(target: Live, cause: string): Promise<void> {
    if (target.disposed) return
    await target.conn.notify(ACP_METHODS.sessionCancel, { sessionId: target.sessionId }).catch((error: unknown) => {
      log('backend.cancelNotifyFailed', { botId: target.botId, reason: causeOf(error) })
    })
    const acknowledged = await Promise.race([
      (target.promptSettled ?? Promise.resolve()).then(() => true),
      sleep(limits.cancelGraceMs).then(() => false),
    ])
    if (acknowledged) return
    log('backend.cancelForced', { botId: target.botId, kind: target.kind, cause })
    await teardownLogging(target)
  }

  async function prompt(target: Live, text: string, signal: AbortSignal): Promise<TurnOutput> {
    if (target.disposed || target.conn.isClosed) throw new TurnFailed(`the ACP process is gone${target.crash === undefined ? '' : `: ${target.crash.message}`}`)
    target.output = ''
    const controller = new AbortController()
    target.inflight = controller
    target.crash = undefined
    const settled = Promise.withResolvers<void>()
    target.promptSettled = settled.promise
    const onAbort = (): void => { controller.abort(signal.reason) }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    const aborted = new Promise<void>((resolve) => {
      controller.signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
    const interrupted = (async (): Promise<never> => {
      await aborted
      const reason: unknown = controller.signal.reason
      if (reason instanceof TurnFailed) {
        // F5 / error budget / worker timeout: the process is not trusted any more.
        await teardownLogging(target)
        throw reason
      }
      await cancelPrompt(target, causeOf(reason))
      throw new TurnCancelled(causeOf(reason))
    })()
    void interrupted.catch(() => undefined)
    // The raw request keeps its map entry until the agent answers (or the process dies), so a late answer is still drained.
    const request = target.conn.request<{ readonly stopReason?: unknown }>(ACP_METHODS.sessionPrompt, { sessionId: target.sessionId, prompt: [{ type: 'text', text }] })
    // `promptSettled` is what a cancel waits for: the agent's answer, whichever way it goes.
    void request.then(() => { settled.resolve() }, () => { settled.resolve() })
    try {
      const result = await Promise.race([request, interrupted])
      if (controller.signal.aborted) return interrupted
      const stopReason = result?.stopReason
      if (!isStopReason(stopReason)) throw new TurnFailed(`ACP agent answered with an unknown stop reason ${JSON.stringify(stopReason ?? null)}`)
      if (stopReason === 'cancelled') throw new TurnCancelled('cancelled by the agent')
      if (stopReason !== 'end_turn') throw new TurnFailed(`ACP agent stopped with '${stopReason}'${target.output.length > 0 ? ` (partial reply: ${target.output.slice(0, 200)})` : ''}`)
      if (target.output.trim().length === 0) throw new TurnFailed('the ACP agent finished its turn without a text reply')
      return { text: target.output }
    } catch (error) {
      // An abort disposes the process, which closes the connection: the abort's own reason is the truth.
      if (controller.signal.aborted) return interrupted
      if (error instanceof ConnectionClosed) throw new TurnFailed(`ACP connection closed: ${error.message}`)
      if (error instanceof JsonRpcError) throw new TurnFailed(`ACP prompt failed (${String(error.code)}): ${error.message.replace(/^JsonRpcError\([^)]*\): /u, '')}`)
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
      settled.resolve()
      target.inflight = undefined
      if (target.kind === 'turn') scheduleIdle(target)
    }
  }

  function sessionOf(target: Live): BackendSession {
    return {
      async deliver(turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
        target.turnOpId = turn.operationId
        const memory = await options.readMemory(target.botId)
        const memorySection = memory.length > 0 && memory !== target.lastMemory ? memory : undefined
        if (memorySection !== undefined) target.lastMemory = memory
        const soul = await options.readSoul(target.botId)
        if (signal.aborted) throw new TurnCancelled(causeOf(signal.reason))
        const output = await prompt(target, composeTurnPrompt({ soul, memory: memorySection, cli: cliFor(target.botId), body: turn.body }), signal)
        // Bounded: the newest `globalPendingTurnsMax` replies are what F18 can still be asked about.
        if (outputs.size >= LIMITS.globalPendingTurnsMax) outputs.delete(outputs.keys().next().value as string)
        outputs.set(turn.operationId, output.text)
        return output
      },
      async cancel(cause) {
        target.inflight?.abort(cause)
        await cancelPrompt(target, cause)
      },
    }
  }

  /**
   * Design 011 §4.2 ③ / 分歧八: `session/fork` on the trunk's own connection — one process, a second session inheriting the trunk's. The
   * agent advertised it at `initialize` (`forkCapable`); a refusal here is the open's rejection (L2): method-not-found means the agent has
   * no `session/fork` at all (final for this trunk's lifetime), anything else marks the turn only. The fork Live shares the trunk's child,
   * connection and token and has its own session id, sink, output and in-flight prompt; it serves one turn and is left in the agent's
   * process afterwards (ACP has no `session/close`, design 011 §8) — forgotten here when its turn ends, aborted with its trunk by the
   * dispose paths (`abortForksOf`, L8). Its id is never reported (N4).
   */
  async function forkSession(trunk: Live, sink: BackendSink, turnOpId: string): Promise<BackendSession> {
    if (!trunk.forkCapable) throw new BackendOpenError('config', false, 'the ACP agent did not advertise session/fork')
    let sessionId: string
    try {
      sessionId = extractSessionId(await withTimeout(trunk.conn.request(ACP_METHODS.sessionFork, { cwd: trunk.cwd, mcpServers: [], sessionId: trunk.sessionId }), 'session/fork'))
    } catch (error) {
      const refused = openError(error, 'session/fork')
      throw new BackendOpenError(refused.kind, !(error instanceof JsonRpcError && error.code === -32601), refused.message)
    }
    const fork: Live = {
      ...trunk, kind: 'fork', sink, sessionId, turnOpId, output: '', lastMemory: trunk.lastMemory,
      inflight: undefined, promptSettled: undefined, crash: undefined, idleTimer: undefined, statusErrors: [], disposed: false,
    }
    forks.set(sessionId, fork)
    log('backend.fork', { botId: fork.botId, roomId: fork.roomId, turnOpId, parent: trunk.sessionId })
    const session = sessionOf(fork)
    return {
      async deliver(turn, signal) {
        try {
          return await session.deliver(turn, signal)
        } finally {
          // The session stays in the agent's process (no `session/close`); nothing here refers to it any more.
          forks.delete(sessionId)
        }
      },
      async cancel(cause) {
        if (forks.has(sessionId)) await session.cancel(cause)
      },
    }
  }

  /** Design 011 L8: a Live's forks end with it — their in-flight prompts are aborted like its own; the connection's close ends the rest. */
  const abortForksOf = (target: Live, cause: string): void => {
    for (const fork of forks.values()) {
      if (fork.conn === target.conn) fork.inflight?.abort(cause)
    }
  }

  /* ------------------------------------------------------------------ Facade */

  return {
    async open(input, sink): Promise<BackendSession> {
      const botId = input.bot.id
      // Design 003 N2: the bot's session of this room; another room has its own process.
      const key = sessionKey(botId, input.roomId)
      // Design 011 §4.2 ③: a fork is a second session on the trunk's connection (`forkSession`), never the trunk itself.
      if (input.fork !== undefined) {
        const trunk = bots.get(key)
        if (trunk === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no live cli-acp session in room ${input.roomId ?? '(none)'} to fork`)
        // L20: the fork shares the trunk's process and so its cwd (N5).
        if (input.cwd !== undefined && input.cwd !== trunk.cwd) throw new BackendOpenError('config', false, `a fork of bot ${botId} must run on the trunk session's cwd ${trunk.cwd}, not ${input.cwd}`)
        return await forkSession(trunk, sink, input.fork.turnOpId)
      }
      const cwd = input.cwd ?? options.fallbackCwd?.(input.bot)
      if (cwd === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no working directory and no fallback cwd is configured`)
      const existing = bots.get(key)
      if (existing !== undefined) {
        // Design 003 F3: an ACP session keeps the cwd it was loaded with; a changed one restarts the process, which reloads the stored session on the new cwd.
        if (existing.cwd === cwd) {
          existing.sink = sink
          return sessionOf(existing)
        }
        log('backend.reopenCwd', { botId, roomId: input.roomId })
        await teardownLogging(existing)
      }
      const target = await start(input, 'turn', cwd, spawnEnv({ botId, dispatchId: undefined, ...(input.roomId === undefined ? {} : { roomId: input.roomId }) }))
      bots.set(key, target)
      target.sink = sink
      scheduleIdle(target)
      try {
        await options.onSession?.(botId, input.roomId, target.sessionId)
      } catch (error) {
        // Design 011 L13: with a worktree prepared, the host writes id + path in one update and this open waits for it — a session
        // must never run on in a worktree the row does not know, so a failed write tears the process just started down and fails the
        // open (turns then reopens once on the room directory). Without a worktree the report is fire-and-forget, as before.
        await teardownLogging(target)
        throw new BackendOpenError('config', false, `the session could not be recorded: ${error instanceof Error ? error.message : String(error)}`)
      }
      return sessionOf(target)
    },

    async openWorker(input, worker): Promise<WorkerSession> {
      const resumeSessionId = worker.resumeSessionId
      const target = await start({ bot: input.bot, cwd: worker.worktreePath }, 'worker', worker.worktreePath, spawnEnv({ botId: input.bot.id, dispatchId: worker.dispatchId }), resumeSessionId)
      // Design 010 R2: `start`'s chain ended on the requested id → the session was resumed; on any other id it fell back to
      // `session/new`, and the round is `fresh` on the pointer brief. R3: both and the id reach host/dispatch before the prompt, so
      // the round records the session the worker really runs on.
      const resumed = resumeSessionId !== undefined && target.sessionId === resumeSessionId
      try { worker.onSession?.({ mode: resumed ? 'resume' : 'fresh', sessionId: target.sessionId }) } catch (error) { log('worker.sessionReportFailed', { botId: input.bot.id, dispatchId: worker.dispatchId, reason: causeOf(error) }) }
      const brief = resumeSessionId === undefined || resumed ? worker.task : worker.freshBrief ?? worker.task
      target.sink = worker.sink
      workers.add(target)
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(limits.workerRunMaxMs)} ms`)) }, limits.workerRunMaxMs)
      timer.unref?.()
      const text = workerPrompt({ botName: input.bot.name, task: brief, cliPath: options.cliPath, dispatchId: worker.dispatchId })
      const report = (status: BackendStatus): void => {
        try { worker.sink.onStatus(status) } catch { /* reported above when it came from the sink itself */ }
      }
      // The prompt chain: every rejection is caught above and `teardownLogging` logs its own, so `run` never rejects.
      const run = prompt(target, text, controller.signal)
        // The run ended without a report (F14 for host/dispatch); a cancel reports nothing.
        .then(() => { if (!controller.signal.aborted) report({ kind: 'idle' }) })
        .catch((error: unknown) => {
          if (!(error instanceof TurnCancelled) && !controller.signal.aborted) report({ kind: 'error', reason: causeOf(error) })
        })
        .then(() => {
          clearTimeout(timer)
          return teardownLogging(target)
        })
      return {
        async cancel(cause) {
          clearTimeout(timer)
          controller.abort(cause)
          await cancelPrompt(target, cause)
          // Design 010 L13 (b): the cancel prompt only waits for the agent's acknowledgement; the teardown is the chain's last step, so a follow-up round's wait on `ended` is the process's real end.
          await run
        },
        ended: run,
      }
    },

    async probeReply(_bot, operationId): Promise<ProbeReply> {
      // In-process outputs only: after a restart the ACP transcript is the agent's own format → `unreadable` (F18 asks the human).
      const text = outputs.get(operationId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },

    // Design 011 F7: the agent's word on `session/fork` comes with `initialize`, inside the open — until then the trunk is
    // not ready (`forkReady`), not unsupported (分歧三). `false` only for an agent known not to advertise it; never throws.
    canFork: (botId, roomId) => {
      const target = bots.get(sessionKey(botId, roomId))
      return target === undefined || target.forkCapable
    },
    // Design 011 L1: the agent advertised `session/fork` for this trunk — known once it answered `initialize`; never throws.
    forkReady: (botId, roomId) => bots.get(sessionKey(botId, roomId))?.forkCapable === true,

    async dispose(): Promise<void> {
      const failures: Error[] = []
      for (const target of [...bots.values(), ...workers]) {
        abortForksOf(target, 'plugin disposed')
        target.inflight?.abort('plugin disposed')
        failures.push(...await teardown(target))
      }
      if (failures.length === 1) throw failures[0] as Error
      if (failures.length > 1) throw new AggregateError(failures, 'cli-acp teardown failed')
    },

    async disposeBot(botId): Promise<void> {
      try {
        // The bot's own sessions — one per room (design 003 N2) — plus every worker it spawned (a worker runs
        // under the bot's id but lives in its own set). An in-flight prompt ends as cancelled, like on unload;
        // the ladder is idempotent, so the prompt's own way out and this one share it. The idle timer goes with the ladder.
        const own = [...[...bots.values()].filter((target) => target.botId === botId), ...[...workers].filter((worker) => worker.botId === botId)]
        for (const target of own) {
          abortForksOf(target, 'bot removed')
          target.inflight?.abort('bot removed')
          await teardownLogging(target)
        }
        cliSections.delete(botId)
      } catch (error) {
        // The port promises "never throws": the orchestrator deletes the bot row first and must not learn a half-deleted bot from here.
        log('backend.disposeBotFailed', { botId, reason: causeOf(error) })
      }
    },

    async disposeRoom(botId, roomId) {
      try {
        const target = bots.get(sessionKey(botId, roomId))
        if (target === undefined) return
        abortForksOf(target, 'session closed')
        target.inflight?.abort('session closed')
        await teardownLogging(target)
      } catch (error) {
        log('backend.disposeRoomFailed', { botId, roomId, reason: causeOf(error) })
      }
    },
  }
}
