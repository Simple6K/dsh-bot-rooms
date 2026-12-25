/**
 * Design 011 §4.2: the delivery of a fork turn. The fork itself happens inside the adapter's `open` (`input.fork`),
 * so a refusal lands before `markDelivered` and the turn simply goes back to the head of its FIFO (L2) — it never
 * fails and never spends an attempt. The live-fork table lives here (N1: capacity only; the badge reads `lineOf` in
 * `index.ts`); steps ④–⑥ are the trunk's own `deliverThrough`, reached through the `internals` seam (J-8 shape), so
 * this file touches nothing else of the scheduler's closure.
 */
import type { Turn } from '../../shared/domain/index.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { causeOf } from '../backends/process.ts'
import { BackendOpenError, type BackendSession, type BackendSink, type BotBackend } from '../ports.ts'
import type { TurnRecord } from '../storage/index.ts'
import type { LineDecisionInput } from './lines.ts'

/** A fork's sink is bound to its own turn (N6): approvals, questions and activity belong to that operationId only. */
export interface LineRef {
  readonly turnOpId: string
}

export interface ForkInternals {
  readonly log: (event: string, data: Record<string, unknown>) => void
  readonly keyOf: (botId: string, roomId: string) => string
  readonly recordOf: (operationId: string) => TurnRecord | undefined
  readonly botOf: (botId: string) => Bot | undefined
  readonly backendOf: (botId: string) => BotBackend | undefined
  /** The cached trunk session of the key (N5: the fork runs on its cwd). */
  readonly trunkOf: (key: string) => { readonly cwd: string | undefined } | undefined
  /** L1: the trunk session is cached and no trunk open is in flight (the scheduler's half of `trunkReady`). */
  readonly trunkReadyOf: (key: string) => boolean
  readonly forgetGeneration: (key: string) => number
  readonly sinkFor: (botId: string, roomId: string, line: LineRef) => BackendSink
  /** Steps ① of a delivery (member / clear-point guards): false = the turn ended undelivered. */
  readonly guarded: (turn: Turn) => Promise<boolean>
  /** Steps ④–⑥ (mark, run, map the outcome, hand the line back through `release`). */
  readonly deliverThrough: (turn: Turn, session: BackendSession, release: () => void) => Promise<void>
  /** Back to the head of the FIFO, still `reserved`; the caller pumps (the refusal catch does — the trunk may have settled meanwhile). */
  readonly requeueHead: (turn: Turn) => void
  readonly notifyQueued: (key: string) => void
  readonly pump: (botId: string, roomId: string) => void
  /** `turns.maxForks` (0 = never fork) and the session cap (0 = none) behind the derived global bound. */
  readonly maxForks: number
  readonly maxOpen: number
  /** Design 011 N11 / L2: turns whose fork was refused retryably, and keys whose backend refused for good. */
  readonly forkRefused: Set<string>
  readonly forkless: Map<string, string>
}

export interface ForkLines {
  /** N1: claims line `n` for the turn synchronously with the pump's decision. */
  claim(key: string, operationId: string, n: number): void
  takenOf(key: string): readonly number[]
  countOf(key: string): number
  /** The keys with a live fork (`hasPending` without a room scans them by bot prefix). */
  keys(): readonly string[]
  total(): number
  /** Design 011 N1: the one way a fork line goes back — no `releaseCapacity`, a fork holds no session slot. */
  free(key: string, operationId: string): boolean
  clear(): void
  /** Everything `lineDecisionOf` needs about a key right now; the pump and the board's `queuedReason` share it. */
  decisionInputOf(botId: string, roomId: string, operationId: string): LineDecisionInput
  deliverFork(turn: Turn, n: number): Promise<void>
}

export function createForkLines(internals: ForkInternals): ForkLines {
  /** `forks: Map<key, Map<operationId, n>>` — the live forks by session key, like `slots` / `fifo` / `sessions`. */
  const forks = new Map<string, Map<string, number>>()

  /** F7: the adapter's word on forking, never thrown — a `forkless` key (L2) or no `canFork` answers false. */
  const canForkOf = (botId: string, roomId: string): boolean => {
    if (internals.forkless.has(internals.keyOf(botId, roomId))) return false
    try {
      const backend = internals.backendOf(botId)
      return backend === undefined ? false : (backend.canFork?.(botId, roomId) ?? false)
    } catch (error) {
      internals.log('backend.canForkFailed', { botId, roomId, reason: causeOf(error) })
      return false
    }
  }
  /**
   * L1 / L21: the adapter's transient half — the resume id is not known yet (stream-json's first init frame), the
   * log has no completed turn (dsh's first turn), the agent has not answered (ACP). Distinct from `canFork` so the
   * room reads the neutral `trunk-busy`, never 「后端不支持分叉」, for a backend that does support forking.
   */
  const forkReadyOf = (botId: string, roomId: string): boolean => {
    try {
      const backend = internals.backendOf(botId)
      return backend === undefined ? false : (backend.forkReady?.(botId, roomId) ?? true)
    } catch (error) {
      internals.log('backend.forkReadyFailed', { botId, roomId, reason: causeOf(error) })
      return false
    }
  }
  const decisionInputOf = (botId: string, roomId: string, operationId: string): LineDecisionInput => {
    const key = internals.keyOf(botId, roomId)
    return {
      taken: takenOf(key),
      maxForks: internals.maxForks,
      globalForks: total(),
      // 分歧十一: the global bound on fork processes, derived — no session cap (0), no bound.
      globalForkMax: internals.maxOpen > 0 ? internals.maxOpen * internals.maxForks : undefined,
      canFork: canForkOf(botId, roomId),
      trunkReady: internals.trunkReadyOf(key) && forkReadyOf(botId, roomId),
      refused: internals.forkRefused.has(operationId),
    }
  }

  const claim = (key: string, operationId: string, n: number): void => {
    let live = forks.get(key)
    if (live === undefined) {
      live = new Map()
      forks.set(key, live)
    }
    live.set(operationId, n)
  }
  const takenOf = (key: string): readonly number[] => [...(forks.get(key)?.values() ?? [])]
  const countOf = (key: string): number => forks.get(key)?.size ?? 0
  const keys = (): readonly string[] => [...forks.keys()]
  const total = (): number => {
    let sum = 0
    for (const live of forks.values()) sum += live.size
    return sum
  }
  const free = (key: string, operationId: string): boolean => {
    const live = forks.get(key)
    if (live === undefined || !live.delete(operationId)) return false
    if (live.size === 0) forks.delete(key)
    return true
  }
  const clear = (): void => { forks.clear() }

  async function deliverFork(turn: Turn, n: number): Promise<void> {
    const { botId, roomId } = turn
    const key = internals.keyOf(botId, roomId)
    if (!(await internals.guarded(turn))) return
    const bot = internals.botOf(botId)
    const backend = internals.backendOf(botId)
    // ② The trunk the fork inherits from (N5): it was busy at the claim, so it was cached. Gone meanwhile (the
    // session cap, a forget) → the turn takes the trunk path like any queued one.
    const trunk = internals.trunkOf(key)
    if (bot === undefined || backend === undefined || trunk === undefined) {
      free(key, turn.operationId)
      internals.requeueHead(turn)
      internals.pump(botId, roomId)
      return
    }
    const generation = internals.forgetGeneration(key)
    let session: BackendSession | undefined
    try {
      // ③ The fork happens here; a refusal is this `open` rejecting (before `markDelivered`, L2).
      session = await backend.open({ bot, roomId, cwd: trunk.cwd, fork: { turnOpId: turn.operationId } }, internals.sinkFor(botId, roomId, { turnOpId: turn.operationId }))
    } catch (error) {
      free(key, turn.operationId)
      const reason = causeOf(error)
      // A refusal the adapter calls final (an ACP agent without `session/fork`) marks the key until its session is
      // replaced; anything else (a spawn that failed, a create that threw) marks the turn only (N11) — a second
      // attempt would be the same unshift → pump → fork → throw loop.
      const final = error instanceof BackendOpenError && !error.retryable
      if (final) internals.forkless.set(key, reason)
      else internals.forkRefused.add(turn.operationId)
      internals.log('turn.forkRefused', { operationId: turn.operationId, botId, roomId, line: n, final, reason })
      internals.requeueHead(turn)
      internals.notifyQueued(key)
      // The trunk may have settled while the fork `open` was pending (slot free, nothing else pumps): `forkRefused` makes
      // `lineDecisionOf` refuse this turn as a fork again, so `pump` takes it as the trunk or returns on `trunk-busy` — no hot loop.
      internals.pump(botId, roomId)
      return
    }
    // L9: the (bot, room) was forgotten while the fork opened — the session is closed on arrival, never delivered into.
    if (internals.forgetGeneration(key) !== generation) {
      await session.cancel('session forgotten').catch((error: unknown) => { internals.log('backend.cancelFailed', { botId, roomId, reason: causeOf(error) }) })
      internals.log('backend.openForgotten', { botId, roomId, opened: true, fork: true })
      free(key, turn.operationId)
      // Settled meanwhile (a clear / a removal): nothing is delivered. Still `reserved` (reserved after the forget):
      // back to the head, and the pump decides again — the trunk session is gone, so it runs as the trunk.
      if (internals.recordOf(turn.operationId)?.state === 'reserved') {
        internals.requeueHead(turn)
        internals.pump(botId, roomId)
      }
      return
    }
    // `cancelRoom` / `cancelBot` settle a reserved fork turn directly (it is not in the FIFO): the fork is closed, not run.
    if (internals.recordOf(turn.operationId)?.state !== 'reserved') {
      await session.cancel('turn ended').catch((error: unknown) => { internals.log('backend.cancelFailed', { botId, roomId, reason: causeOf(error) }) })
      free(key, turn.operationId)
      return
    }
    internals.log('turn.fork', { operationId: turn.operationId, botId, roomId, line: n })
    // ⑥ Like the trunk's slot (同形): the line goes back with the turn's settlement — `settle` → `releaseFork` on the
    // normal path, this callback only when the turn is already terminal or gone when the delivery leaves the adapter.
    await internals.deliverThrough(turn, session, () => {
      if (free(key, turn.operationId)) internals.notifyQueued(key)
    })
  }

  return { claim, takenOf, countOf, keys, total, free, clear, decisionInputOf, deliverFork }
}
