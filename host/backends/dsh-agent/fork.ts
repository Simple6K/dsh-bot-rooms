/**
 * Design 011 §4.2 ③, the dsh-agent column: a fork is a seeded child of the trunk's agent session — the trunk's event prefix as `seed`
 * (`buildForkSeed`, `dsh-session`), `parentSession` / `isSeeded` in the child's header and `inheritedEventCount = boundary + 1`, and NO
 * `parentSource`: the plugin cannot read `persistedEventCount`, and a prefix the parent has not persisted yet is refused by the
 * persistence backend; the child's log is stored whole instead (分歧十). dsh 0.4 (`DECISIONS.md` AI): the child is `sessionData.create(header,
 * { seed, inheritedEventCount })` and the agent `registry.createFromData(data, { setup })` — `registry.create` only starts an empty Session
 * now and refuses a seed. The boundary is the host's own
 * default (`session-controller` `latestCompletedPrefixBoundary`, `commands.ts:74-84`): the latest completed turn, never the one in
 * progress (L21) — a trunk whose first turn is still running has none, and `forkReady` says so before any fork is attempted.
 *
 * The fork is a `Live` like the trunk's — the same scope composition and the same `runTurn` — under `${sessionKey}\u0000<turnOpId>`, so the
 * `session/event` listener routes its activity and its reply to its own turn. Its id is never reported (N4); it is disposed when its
 * `deliver` returns, or when it is cancelled before one (F1 / 分歧九); `disposeRoom` / `disposeBot` end it with its trunk (L8).
 */
import { randomUUID } from 'node:crypto'
import { buildForkSeed, buildSessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type { AgentCancelCause, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  BackendOpenError, TurnCancelled,
  type BackendSession, type BackendSink, type BotBackendInput, type TurnInput, type TurnOutput,
} from '../../ports.ts'
import type { Log } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import { hasCompletedTurn, type AgentRegistryLike, type SessionDataRegistryLike } from './shared.ts'
import type { AgentSetupLike, Live } from './index.ts'

/** What `index.ts` hands over: its registry accessors, the live table, the scope composer and the turn runner (the trunk's own). */
export interface ForkDeps {
  readonly registry: () => AgentRegistryLike
  /** dsh 0.4: `ctx.sessionData`, which stores the fork's header and seed before `createFromData`. */
  readonly sessionData: () => SessionDataRegistryLike
  readonly live: Map<string, Live>
  readonly scopeOf: (botId: string, roomId: string | undefined, soul: string) => { readonly setup: AgentSetupLike; setState(state: Live): void }
  readonly runTurn: (state: Live, sink: BackendSink, botId: string, turn: TurnInput, signal: AbortSignal) => Promise<TurnOutput>
  readonly readSoul: (botId: string) => Promise<string>
  readonly log: Log
}

/**
 * The latest completed-turn boundary of an event log, as the host's `latestCompletedPrefixBoundary` computes it: the last `turn/end`, then
 * the standalone events after it up to the next `turn/start` or an appended `user/message` (the next turn's prompt is not inherited). With
 * a turn open (`openTurnStartSeq`) only the log before its `turn/start` is looked at. Seqs are the indexes (`buildForkSeed` requires a
 * contiguous log from zero). `undefined` = no completed turn.
 */
export function completedBoundaryOf(events: readonly SessionEvent[], openTurnStartSeq: number | null): number | undefined {
  const limit = openTurnStartSeq === null ? events.length : openTurnStartSeq
  let lastTurnEnd = -1
  for (let index = limit - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/end') {
      lastTurnEnd = index
      break
    }
  }
  if (lastTurnEnd < 0) return undefined
  let boundary = lastTurnEnd
  for (let next = boundary + 1; next < limit; next += 1) {
    const event = events[next]
    if (event === undefined) break
    if (event.type === 'turn/start' || (event.type === 'user/message' && event.surfaceOp === 'append')) break
    boundary = next
  }
  return boundary
}

export async function openForkAgent(deps: ForkDeps, trunk: Live, input: BotBackendInput, sink: BackendSink, turnOpId: string): Promise<BackendSession> {
  const botId = input.bot.id
  const registry = deps.registry()
  const turnBoundaryOf = registry.turnBoundaryOf
  // Final: a registry without turn boundaries can never fork here; the key is marked forkless until its session is replaced (L2).
  if (turnBoundaryOf === undefined) throw new BackendOpenError('config', false, 'the agent registry cannot report turn boundaries: forking is unavailable')
  const parent = trunk.handle.agent.session
  const projection = turnBoundaryOf.call(registry, parent)
  // Retryable: `forkReady` said yes a moment ago — the turn goes back to the FIFO, and so does the key's chance to fork again.
  if (!hasCompletedTurn(projection)) throw new BackendOpenError('protocol', true, `session ${parent.id} has no completed turn to fork from`)
  const events = await parent.readEvents()
  const at = completedBoundaryOf(events, projection.openTurnStartSeq)
  const boundaryEvent = at === undefined ? undefined : events[at]
  if (at === undefined || boundaryEvent === undefined || boundaryEvent.seq !== at) {
    throw new BackendOpenError('protocol', true, `session ${parent.id} has no completed turn boundary to fork from`)
  }
  const soul = await deps.readSoul(botId)
  const scope = deps.scopeOf(botId, input.roomId, soul)
  // dsh 0.4: a 0.3 registry (no `createFromData`) still takes the seed in `create`; retryable, so the turn queues behind the trunk meanwhile.
  if (registry.createFromData === undefined) throw new BackendOpenError('protocol', true, 'the agent registry cannot start a seeded session (dsh < 0.4): forking is unavailable')
  const childId = brandString<SessionId>(`bot-rooms-fork-${botId}-${input.roomId ?? 'noroom'}-${randomUUID()}`)
  let data
  try {
    data = await deps.sessionData().create(
      buildSessionHeader(childId, { ...(trunk.cwd === undefined ? {} : { cwd: trunk.cwd }), parentSession: parent.id, isSeeded: true }),
      { seed: buildForkSeed(events, boundaryEvent.seq), inheritedEventCount: SessionLogOffset(at + 1) },
    )
  } catch (error) {
    throw new BackendOpenError('config', true, `forking session ${parent.id} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  let handle: AgentHandle
  try {
    handle = await registry.createFromData(data, { setup: scope.setup })
  } catch (error) {
    // The registry closes data it rejected only on its own startup path; a refusal before that leaves the stored child to us.
    await data.close().catch(() => undefined)
    throw new BackendOpenError('config', true, `forking session ${parent.id} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const state: Live = { botId, handle, cwd: trunk.cwd, sink, turnOpId, output: '', lastMemory: trunk.lastMemory }
  scope.setState(state)
  const key = `${sessionKey(botId, input.roomId)}\u0000${turnOpId}`
  deps.live.set(key, state)
  deps.log('backend.fork', { botId, roomId: input.roomId, turnOpId, parent: parent.id, boundary: at })
  let closed = false
  let closedWith = ''
  let delivering = false
  /** Off the table first (a late event or approval then finds no sink), aborted, then disposed; once, whichever way the fork ends. */
  const close = async (reason: string): Promise<void> => {
    if (closed) return
    closed = true
    closedWith = reason
    deps.live.delete(key)
    try {
      handle.agent.cancel({ kind: 'user', reason } as unknown as AgentCancelCause)
    } catch (error) {
      deps.log('backend.cancelFailed', { botId, reason: String(error) })
    }
    await handle.dispose().catch((error: unknown) => { deps.log('backend.agentDisposeFailed', { botId, reason: String(error) }) })
  }
  // `disposeRoom` / `disposeBot` reach a fork through the table (L8): they end it the same way, once, whether or not its turn is still running.
  state.close = (reason) => close(reason)
  return {
    async deliver(turn, signal) {
      // Closed before any deliver (L9): the reason it was closed with is the turn's — turns never delivers after a cancel, this is the guard.
      if (closed) throw new TurnCancelled(closedWith)
      delivering = true
      try {
        // L24 / 分歧七: the seed ends at a completed turn, so the trunk's in-progress request is not in it; the turn body's fork preamble
        // (S5) still tells the fork it is a parallel line.
        return await deps.runTurn(state, sink, botId, turn, signal)
      } finally {
        delivering = false
        await close('fork turn ended')
      }
    },
    async cancel(cause) {
      // 分歧九: a cancel before any `deliver` (L9) ends the agent now (`close` aborts it first); during one, the delivery's own exit disposes it.
      if (delivering) {
        try {
          handle.agent.cancel({ kind: 'user', reason: cause } as unknown as AgentCancelCause)
        } catch (error) {
          deps.log('backend.cancelFailed', { botId, reason: String(error) })
        }
        return
      }
      await close(cause)
    },
  }
}
