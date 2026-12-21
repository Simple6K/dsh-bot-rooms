/**
 * L3 ports (design 3.4 / 3.5, ADR-4, C2): type-only declarations, no dsh imports (R2). dsh types
 * (`Agent`, `SessionEvent`, scope) appear only inside the L4 adapters that implement these.
 */
import type { ApprovalOutcome } from '../shared/protocol/enums.ts'
import type { Bot, Question, RoomMessage, TurnTrigger } from '../shared/domain/types.ts'

export type { ApprovalOutcome }

/** Opaque agent scope `backends/dsh-agent` hands to `ToolRegistrar.register`; its shape is dsh's, not ours. */
export type ToolScope = object

/** Identity a backend binds a session to; the home directory is never the agent cwd (R6). */
export interface BotBackendInput {
  readonly bot: Bot
  /** The room's working directory, else the bot's own workingDirs[0], else undefined (design 003 N1). */
  readonly cwd: string | undefined
  /**
   * The room the session is for (design 003 N2: one session per bot per room). Always set by `turns`
   * for a turn session; absent only for a worker's input, whose session is the dispatch's own.
   */
  readonly roomId?: string | undefined
}

export interface ApprovalRequest {
  readonly callId: string
  readonly toolName: string
  readonly reason?: string | undefined
  readonly turnOpId: string
  /**
   * Set when a worker (not a turn) is asking: the dispatch the card attaches to (`host/dispatch` holds the
   * resolver then); `turnOpId` is empty for such a request.
   */
  readonly dispatchId?: string | undefined
}

/**
 * S2: a structured question the backend raises for a running turn (ccb-dev / claude-code
 * `AskUserQuestion` arriving through the prompt channel). The host turns it into a question card
 * attached to the turn — no work item — and the Promise settles with the human's picks.
 */
export interface QuestionRequest {
  /** The agent's tool call id (dedup inside the turn); empty → the host mints one. */
  readonly callId: string
  readonly toolName: string
  /** Card title: the agent's own header, else the tool name. */
  readonly title: string
  readonly questions: readonly Question[]
  readonly turnOpId: string
}

/** What the human did with a question card: one array of chosen labels per question (option order), or a dismissal. */
export type QuestionOutcome =
  | { readonly kind: 'answered'; readonly choices: readonly (readonly string[])[] }
  | { readonly kind: 'denied'; readonly message: string }

export interface ProgressStep {
  readonly at: number
  readonly text: string
}

/**
 * Design 008 K4: a turn's activity signal, raised through `BackendSink.onActivity`. Any output at all is a
 * `heartbeat`; a tool call is a `tool-start` paired with its `tool-end` by `callId` (an empty id on a start
 * still opens a line; an empty id on an end is dropped). `detail` is already redacted and cut by the adapter.
 */
export type TurnActivityEvent =
  | { readonly type: 'heartbeat' }
  | { readonly type: 'tool-start'; readonly callId: string; readonly name: string; readonly detail?: string | undefined }
  | { readonly type: 'tool-end'; readonly callId: string; readonly outcome: 'done' | 'failed' }

/** Status the adapter reports for a session; `error` carries the adapter's reason text. */
export type BackendStatus = { readonly kind: 'open' } | { readonly kind: 'idle' } | { readonly kind: 'error'; readonly reason: string }

/**
 * Callbacks the backend raises (design 3.4 BackendSink). `onApproval` must return the Promise the
 * human resolves — never a default. `onStatus` errors are counted by turns (≥ 5 / min → F5).
 * `onQuestion` (S2) is optional: a sink without it cannot take questions, and a backend must then
 * deny the ask rather than invent an answer.
 */
export interface BackendSink {
  onStatus(state: BackendStatus): void
  onApproval(request: ApprovalRequest): Promise<ApprovalOutcome>
  onQuestion?(request: QuestionRequest): Promise<QuestionOutcome>
  onProgress(step: ProgressStep): Promise<void>
  /**
   * Design 008 K4: optional and synchronous — a sink without it (worker sinks, a test double) gives the turn the
   * plain wall-clock budget of today; a backend that has it must not await it or let it throw. `onProgress`
   * stays the worker card's persisted channel and is untouched by activity.
   */
  onActivity?(event: TurnActivityEvent): void
}

export interface TurnInput {
  readonly operationId: string
  readonly trigger: TurnTrigger
  /** Already assembled by `domain.buildTurnBody` (I12). */
  readonly body: string
  /** Empty for `handoff_result`; otherwise frozen per `contextVersion` (I4). */
  readonly catchUp: string
}

export interface TurnOutput {
  readonly text: string
}

export interface BackendSession {
  /** Throws TurnFailed; an aborted signal throws TurnCancelled; never returns a default value. */
  deliver(input: TurnInput, signal: AbortSignal): Promise<TurnOutput>
  cancel(cause: string): Promise<void>
}

export interface WorkerSession {
  /** Idempotent; no deliver — worker results arrive through the `worker-done` CLI verb. */
  cancel(cause: string): Promise<void>
}

export interface WorkerInput {
  readonly worktreePath: string
  readonly task: string
  /**
   * The worker's sink. `onProgress` feeds the progress card; `onApproval` is a permission request
   * of the worker (a tool other than a question) that `host/dispatch` turns into an approval card on
   * the dispatch and settles with the human's decision — `cancelled` when the dispatch settles,
   * `unavailable` when no live dispatch can show a card; `onQuestion` is never called for a worker
   * (a worker cannot ask). `onStatus` `{kind:'idle'}` = the worker's run ended without a report and
   * `{kind:'error'}` = it crashed — `host/dispatch` turns either into F14 `unknown` when the dispatch
   * is still `running` (a report that already landed makes the status a no-op). A cancel never
   * reports, and neither does an adapter's own F12 timer: the budget is `host/dispatch`'s (it
   * cancels the worker and settles `failed` itself).
   */
  readonly sink: BackendSink
  /** The dispatch the worker reports `progress` / `worker-done` for (ADR-13 CLI contract, worker-scope tools). */
  readonly dispatchId?: string | undefined
  /**
   * The room the dispatch was started in: the room level of the permission rule is read from it
   * (`shared/domain/permissions.ts`). Absent → only the bot level applies.
   */
  readonly roomId?: string | undefined
}

/** Optional teardown a `BotBackend` may offer beyond the frozen port; `createBackends` calls it on unload. */
export interface DisposableBackend {
  dispose(): Promise<void>
}

/** C4: a read failure is `unreadable`, never `none`. */
export type ProbeReply = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'none' } | { readonly kind: 'unreadable' }

export interface BotBackend {
  /**
   * One session per bot per room for turn delivery (design 003 N2), opened lazily on first delivery;
   * a second `open` of the same (bot, room) hands back that session with the new sink.
   */
  open(input: BotBackendInput, sink: BackendSink): Promise<BackendSession>
  /** One independent session per worker (≤ 3 / bot, ≤ 8 global). */
  openWorker(input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession>
  probeReply(bot: Bot, operationId: string): Promise<ProbeReply>
  /**
   * Design 002 S4 (`bot.remove`): everything the adapter owns of one bot goes — its sessions, child
   * processes, agent and CLI tokens. A bot the adapter holds nothing of is a no-op; it never throws
   * (a failure is logged and the rest still goes). It does not refuse a later `open`: whether a bot
   * may open a session is the turns module's gate (D3), not the adapter's.
   */
  disposeBot?(botId: string): Promise<void>
  /**
   * Design 003: closes the bot's session of one room only (the room was removed, the bot left it, or
   * the session cap chose it). The stored session id stays, so the next `open` of that (bot, room)
   * resumes it. Same contract as `disposeBot`: never throws, a no-op when nothing is held.
   */
  disposeRoom?(botId: string, roomId: string): Promise<void>
}

export interface GitWorktree {
  prepare(repo: string, branch: string): Promise<{ readonly path: string; readonly baseCommit: string }>
  remove(path: string): Promise<void>
}

/**
 * What the backend knows about the scope it hands over. Identity is never taken from tool
 * arguments (3.4 `ToolContext.botId`): the session id lets `host/tools` keep its worker-session
 * registry, and a `workerDispatchId` marks the scope as a worker opened for that dispatch, which
 * then receives the worker tools instead of the bot's.
 */
export interface ToolScopeBinding {
  readonly sessionId: string | undefined
  readonly workerDispatchId: string | undefined
  /** The room the session belongs to (design 003 N5): the bot's tools act in it instead of guessing from the turns. Absent for a worker. */
  readonly roomId?: string | undefined
}

/** Narrow callback port (C2 / R4): `host/tools` implements, `backends/dsh-agent` calls after create / resume. */
export interface ToolRegistrar {
  register(scope: ToolScope, botId: string, binding?: ToolScopeBinding): void
}

/**
 * Narrow callback port (C2 / R7): `backends/skills-home` implements, `backends/dsh-agent` calls
 * from the agent scope setup so the bot's home `skills/` is registered into that scope's layer.
 */
export interface SkillMount {
  /** Registers the home skills provider into `scope`; a no-op log when `scope.skills` is absent. */
  attach(scope: ToolScope, botId: string): void
}

/** Catch-up history reader the turns module hands a reservation; pure read, in-memory (design 1.5 step 1.5). */
export interface HistoryReader {
  recent(roomId: string, limit: number): readonly RoomMessage[]
  /** operationId → completed reply text for bot replies in the window. */
  completed(roomId: string, window: readonly RoomMessage[]): ReadonlyMap<string, string>
}

/* ---------- error types thrown across the port (design 3.4 failure column) ---------- */

export type BackendOpenErrorKind = 'no-factory' | 'spawn' | 'config' | 'protocol'

export class BackendOpenError extends Error {
  readonly kind: BackendOpenErrorKind
  readonly retryable: boolean
  constructor(kind: BackendOpenErrorKind, retryable: boolean, message: string) {
    super(`BackendOpenError(${kind}${retryable ? ', retryable' : ''}): ${message}`)
    this.name = 'BackendOpenError'
    this.kind = kind
    this.retryable = retryable
  }
}

export class TurnFailed extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`TurnFailed: ${reason}`)
    this.name = 'TurnFailed'
    this.reason = reason
  }
}

export class TurnCancelled extends Error {
  override readonly cause: string
  constructor(cause: string) {
    super(`TurnCancelled: ${cause}`)
    this.name = 'TurnCancelled'
    this.cause = cause
  }
}

export class WorktreeFailed extends Error {
  readonly stderr: string
  constructor(stderr: string) {
    super(`WorktreeFailed: ${stderr}`)
    this.name = 'WorktreeFailed'
    this.stderr = stderr
  }
}

export class ToolRegisterError extends Error {
  constructor(message: string) {
    super(`ToolRegisterError: ${message}`)
    this.name = 'ToolRegisterError'
  }
}

