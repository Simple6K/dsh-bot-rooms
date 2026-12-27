/**
 * What the two session paths of `backends/dsh-agent` share (`./index.ts` for turns, `./worker.ts` for workers): the
 * structural typings of dsh's agent registry and scoped events, and the classification of a route failure a signed-in
 * account route can cure.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle, TurnBoundaryProjection } from '@deepseek-ai/dsh-agent'
import type { Session, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'

/** `ctx.agents` as used here (`packages/core/agent/src/index.ts:455,474`). */
export interface AgentRegistryLike {
  create(options: Parameters<Context['agents']['create']>[0]): Promise<AgentHandle>
  resume(options: Parameters<Context['agents']['resume']>[0]): Promise<AgentHandle>
  /**
   * dsh 0.4 (2026-12-28, `DECISIONS.md` AI): `create` starts an empty Session only and refuses a seed; a seeded child — our fork —
   * is data the `sessionData` service stores first (`SessionDataRegistryLike`), then handed here. Absent on a 0.3 registry, which
   * still takes the seed in `create` (the fork path then refuses retryably: the host predates the migration).
   */
  createFromData?(data: SessionData, options: Parameters<Context['agents']['createFromData']>[1]): Promise<AgentHandle>
  /**
   * Design 011 分歧十 / L21: the turn and step positions of a live Session (`AgentRegistry.turnBoundaryOf`) — what says whether the trunk
   * has a completed turn to fork from. Optional so a registry double without it still serves the trunk path (it then never forks).
   */
  turnBoundaryOf?(session: Session): TurnBoundaryProjection
}

/**
 * Whether the session has a completed turn to fork from (the host's `session/fork-unavailable` rule,
 * `session-controller/src/commands.ts:275-285`): between turns every started turn ended; with a turn open, the one before it did.
 * `lastTurn` counts `turn/start`s from 1 (`agent-loop/src/agent.ts:322`).
 */
export function hasCompletedTurn(boundary: TurnBoundaryProjection): boolean {
  return boundary.openTurnStartSeq === null ? boundary.lastTurn >= 1 : boundary.lastTurn >= 2
}

/**
 * The `Events` augmentations of `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-user-approval` do not
 * reach our program through the `link:` checkout under `preserveSymlinks` (recorded in DECISIONS),
 * so both event subscriptions are typed structurally against the signatures read from source.
 */
export interface EventSource {
  on(name: string, listener: (...args: any[]) => unknown): () => void
}

/** One failed step or turn as `agent/error` reported it (`runtime-types.ts:430`). */
export interface AgentFailure {
  readonly message: string
  readonly code: string
}

/**
 * Whether a failure means "this route has no credential" (the API-key route's `MISSING_CREDENTIAL`,
 * `packages/llm/llm-deepseek-api-key/src/index.ts:64-66`): retrying the same route cannot help, but
 * the signed-in route may.
 */
export function isMissingCredential(failure: AgentFailure): boolean {
  return failure.code === 'MISSING_CREDENTIAL' || /no API key for provider route/iu.test(failure.message)
}

/** The host recorded no default model, so the agent has none to run on (ADR-7: the bot presets none). */
export function isNoModelSelection(failure: AgentFailure): boolean {
  return /has no provider\/model|no model selection/iu.test(failure.message)
}

/** Failures a route pick can cure: no credential on the default route, or no selection at all. */
export function needsRoutePick(failure: AgentFailure): boolean {
  return isMissingCredential(failure) || isNoModelSelection(failure)
}

/** `ctx.sessionData` as the fork path uses it (dsh 0.4): it stores the child's header and seed; `create` without `parentSource` stores the child's log whole (分歧十 kept). */
export interface SessionDataRegistryLike {
  create(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData>
}
