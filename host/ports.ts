/**
 * L3 ports (design 3.4 / 3.5, ADR-4, C2): type-only declarations, no dsh imports (R2). dsh types
 * (`Agent`, `SessionEvent`, scope) appear only inside the L4 adapters that implement these.
 */
import type { ApprovalOutcome } from '../shared/protocol/enums.ts'
import type { Bot, RoomMessage, TurnTrigger } from '../shared/domain/types.ts'

export type { ApprovalOutcome }

/** Opaque agent scope `backends/dsh-agent` hands to `ToolRegistrar.register`; its shape is dsh's, not ours. */
export type ToolScope = object

/** Identity a backend binds a session to; the home directory is never the agent cwd (R6). */
export interface BotBackendInput {
  readonly bot: Bot
  /** Member's own workingDirs[0], else room default, else undefined (design 2.4 取值顺序). */
  readonly cwd: string | undefined
}

export interface ApprovalRequest {
  readonly callId: string
  readonly toolName: string
  readonly reason?: string | undefined
  readonly turnOpId: string
}

export interface ProgressStep {
  readonly at: number
  readonly text: string
}

/** Status the adapter reports for a session; `error` carries the adapter's reason text. */
export type BackendStatus = { readonly kind: 'open' } | { readonly kind: 'idle' } | { readonly kind: 'error'; readonly reason: string }

/**
 * Callbacks the backend raises (design 3.4 BackendSink). `onApproval` must return the Promise the
 * human resolves — never a default. `onStatus` errors are counted by turns (≥ 5 / min → F5).
 */
export interface BackendSink {
  onStatus(state: BackendStatus): void
  onApproval(request: ApprovalRequest): Promise<ApprovalOutcome>
  onProgress(step: ProgressStep): Promise<void>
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
  readonly sink: BackendSink
}

/** C4: a read failure is `unreadable`, never `none`. */
export type ProbeReply = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'none' } | { readonly kind: 'unreadable' }

export interface BotBackend {
  /** One session per bot for turn delivery; opened lazily on first delivery. */
  open(input: BotBackendInput, sink: BackendSink): Promise<BackendSession>
  /** One independent session per worker (≤ 3 / bot, ≤ 8 global). */
  openWorker(input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession>
  probeReply(bot: Bot, operationId: string): Promise<ProbeReply>
}

export interface GitWorktree {
  prepare(repo: string, branch: string): Promise<{ readonly path: string; readonly baseCommit: string }>
  remove(path: string): Promise<void>
}

/** Narrow callback port (C2 / R4): `host/tools` implements, `backends/dsh-agent` calls after create / resume. */
export interface ToolRegistrar {
  register(scope: ToolScope, botId: string): void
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

