/**
 * Design 010 §4.1 ②–④ / §4.2: the follow-up round — the orchestration around `start`'s tail. Every fact of the lineage
 * (round, root, tip) is derived from `followUpOf` on read (`shared/domain/dispatch-lineage.ts`, N7). This module adds no
 * settlement logic of its own: the cancel and the open are `host/dispatch/index.ts`'s, reached through `FollowUpInternals`
 * — the one seam (§3). The order matters: every guard that can refuse runs before the tip is cancelled (L14), so a dispatch
 * whose item was deleted or whose bot lost its worker backend is never killed first and refused afterwards.
 */
import { existsSync } from 'node:fs'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { FOLLOW_UP_CANCEL_REASON, FOLLOW_UP_MODES, cutTailAtCodeUnits, followUpBrief, isFollowUpCancel, lineageOf, repoAllowed, revisionBrief, tipOf } from '../../shared/domain/index.ts'
import type { Bot, FollowUpMode, FollowUpOpened, PreviousRound, WorkerReceiptOutcome } from '../../shared/domain/index.ts'
import type { DispatchDeps, DispatchModule } from './index.ts'
import { newId } from '../ids.ts'
import type { WorkerSession } from '../ports.ts'
import type { DispatchRecord, Storage } from '../storage/index.ts'

/** What `openRound` opens: a round's place and texts, every guard already passed by its caller. */
export interface RoundInput {
  readonly id: string
  readonly bot: Bot
  readonly roomId: string
  readonly repo: string
  readonly branch: string
  readonly worktreePath: string
  readonly baseCommit: string
  /** The record's and the card's text: round 1's task, a follow-up's revision. */
  readonly task: string
  /** What the worker reads (`WorkerInput.task`): the task, or the follow-up brief by mode (design 010 §6 分歧一). */
  readonly brief: string
  readonly itemId: string | undefined
  readonly followUpOf: string | undefined
  /** A failed open gives the worktree back only when the round owns it (round 1); a follow-up shares round 1's (N2). */
  readonly ownsWorktree: boolean
  /** Design 010 R2: the previous round's worker session to resume (`mode: 'resume'` with a stored id); absent = a fresh session. */
  readonly resumeSessionId?: string | undefined
  /** The `fresh` brief, for a backend that cannot restore `resumeSessionId` and opens a new session instead (R2 fallback). */
  readonly freshBrief?: string | undefined
}

/** The seam `createDispatch` hands over (design 010 §3): the only way this file reaches that module's closures. */
export interface FollowUpInternals {
  readonly table: Storage['dispatches']
  readonly cancelDispatch: (dispatchId: string, reason: string, receipt: WorkerReceiptOutcome | undefined) => Promise<void>
  readonly openRound: (input: RoundInput) => Promise<FollowUpOpened>
  readonly reservedSlots: Map<string, string>
  /** Per dispatch, the promise that settles with the session once it is registered (rejected once a stray was cancelled or the record failed open); present from the record's creation (L13 c). */
  readonly openings: Map<string, Promise<WorkerSession>>
  /** Settled records whose execution has not ended yet — the session's `ended`, filled by `releaseWorker` (L13 a). */
  readonly retiring: Map<string, Promise<void>>
  /** The tips whose worktree a follow-up has taken over: round 1's failed open must not give it back meanwhile (N2). */
  readonly claimed: Set<string>
}

export type FollowUpDeps = Pick<DispatchDeps, 'storage' | 'bots' | 'openWorker' | 'itemOf' | 'shell' | 'followUpRoundsMax' | 'workerRetireWaitMs' | 'log'>

/** One `git log` in a worktree is fast; a hung git (a prompt, a lock) must not hold the worker's tool call longer than this. */
const PREV_ROUND_GIT_TIMEOUT_MS = 10_000

// The commit range goes through `/bin/sh -c`: quoted, so a record cannot turn into a command.
const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

export function createFollowUp(internals: FollowUpInternals, deps: FollowUpDeps): Pick<DispatchModule, 'followUp' | 'previousRound'> {
  const log = deps.log ?? (() => undefined)
  const max = deps.followUpRoundsMax ?? LIMITS.workerFollowUpRoundsMax
  const retireWaitMs = deps.workerRetireWaitMs ?? LIMITS.workerRetireWaitMs
  /** Per lineage root, in memory (a restart has no follow-up in flight): the second of two concurrent revisions is refused before its first await (L7). */
  const lineageLocks = new Set<string>()
  const lookup = (id: string): DispatchRecord | undefined => internals.table.get(id)

  /** `start`'s 3 / 8 rule with the tip left out of the count: it is about to be cancelled, or already settled (§4.1 ②, L8). */
  const poolRefusal = (botId: string, exclude: string): string | undefined => {
    const live = internals.table.list().filter((record) => record.state === 'running' && record.id !== exclude)
    const reserved = [...internals.reservedSlots.values()].filter((owner) => owner === botId).length
    if (live.filter((record) => record.botId === botId).length + reserved >= LIMITS.workersPerBotMax) return `${botId} >= ${String(LIMITS.workersPerBotMax)}`
    if (live.length + internals.reservedSlots.size >= LIMITS.workersGlobalMax) return `global >= ${String(LIMITS.workersGlobalMax)}`
    return undefined
  }

  /** The tip's open as a void promise: settled once its session is registered, or once its stray was cancelled / it failed open. */
  const openingOf = (dispatchId: string): Promise<void> | undefined => internals.openings.get(dispatchId)?.then(() => undefined, () => undefined)

  /**
   * L13: the previous round's execution may outlive its record (`report` never cancels the session; the agent finishes its own
   * turn first). Bounded by `workerRetireWaitMs` — past it the round opens anyway (today's 「human cancels and dispatches
   * again at once」 risk) and the log says so; the answer says whether the bound was hit, which a `resume` refuses on (L31). An
   * open still in flight (the tip settled while its worker was being spawned) is waited for the same way, before the cancel: a
   * cancel that finds no session would leave the stray to be spawned into the worktree the new round is about to use. Past the
   * bound the stray is `openRound`'s re-check's to cancel.
   */
  const waitBounded = async (dispatchId: string, ended: Promise<void> | undefined, phase: 'open' | 'retire'): Promise<boolean> => {
    if (ended === undefined) return false
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = await Promise.race([
      ended.then(() => false, () => false),
      new Promise<true>((resolve) => {
        timer = setTimeout(() => { resolve(true) }, retireWaitMs)
        timer.unref?.()
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)
    if (timedOut) log('dispatch.retireWaitTimedOut', { dispatchId, waitMs: retireWaitMs, phase })
    return timedOut
  }

  /**
   * The D4 cancel, bounded like the waits: `cancelDispatch` settles the record before it awaits the backend's teardown, and the
   * retire wait that follows is the real safety — a teardown that never answers must not hold the lineage lock, the pool slot
   * and the claim for good (J-10's rule for every wait here). A rejection still propagates (L12).
   */
  const cancelBounded = async (dispatchId: string, reason: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      internals.cancelDispatch(dispatchId, reason, undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => { log('dispatch.cancelWaitTimedOut', { dispatchId, waitMs: retireWaitMs }); resolve() }, retireWaitMs)
        timer.unref?.()
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)
  }

  /** A refusal after the tip was cancelled is L8's class (the tip stays cancelled, the same tip can be retried): logged so the log says why. */
  const lateRefusal = (stage: 'recheck' | 'retire', code: 'RoomNotFound' | 'BotNotFound' | 'invalidRequest', id: string, detail?: string): BotRoomsError => {
    const error = new BotRoomsError(code, detail ?? id)
    log('dispatch.followUpFailed', { id, stage, code })
    return error
  }

  /** `git log --oneline <baseCommit>..HEAD` in the lineage's worktree — the whole chain's commits (N2); any failure → [] + log, never thrown (L22). */
  const commitsOf = async (record: DispatchRecord): Promise<readonly string[]> => {
    if (deps.shell === undefined) return []
    try {
      const result = await deps.shell({
        cwd: record.worktreePath,
        command: `git --no-optional-locks log --oneline -n ${String(LIMITS.workerPrevRoundCommitsMax)} ${shellQuote(`${record.baseCommit}..HEAD`)}`,
        timeoutMs: PREV_ROUND_GIT_TIMEOUT_MS, maxOutputChars: LIMITS.itemTextMax,
      })
      if (result.exitCode !== 0) {
        log('dispatch.prevRoundGitFailed', { dispatchId: record.id, exitCode: result.exitCode, stderr: cutTailAtCodeUnits(result.stderr, LIMITS.workerReceiptStepMax) })
        return []
      }
      return result.stdout.split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, LIMITS.workerPrevRoundCommitsMax)
        .map((line) => cutTailAtCodeUnits(line, LIMITS.workerReceiptStepMax))
    } catch (error) {
      log('dispatch.prevRoundGitFailed', { dispatchId: record.id, reason: String(error) })
      return []
    }
  }

  return {
    async followUp(botId, input) {
      const record = internals.table.get(input.dispatchId)
      if (record === undefined) throw new BotRoomsError('UnknownDispatch', input.dispatchId)
      // N6: only the dispatching bot follows up (R1: a human quotes the worker card, and the bot decides the mode in its own turn).
      if (botId !== record.botId) throw new BotRoomsError('NotOwner', input.dispatchId)
      const revision = input.revision.trim()
      if (revision.length === 0) throw new BotRoomsError('invalidRequest', 'revision is blank')
      // N6: the wire enumerates the mode; a caller that reaches the module without it (a tool, a test) is checked here too.
      if (!FOLLOW_UP_MODES.includes(input.mode)) throw new BotRoomsError('invalidRequest', `mode must be one of ${FOLLOW_UP_MODES.join(', ')}`)
      const bot = deps.bots.get(record.botId)
      if (bot === undefined) throw new BotRoomsError('BotNotFound', record.botId)
      const room = deps.storage.rooms.get(record.roomId)
      if (room === undefined) throw new BotRoomsError('RoomNotFound', record.roomId)
      // —— every refusal from here has no side effect and comes before the cancel (L14) ——
      const lineage = lineageOf(lookup, record.id, max)
      if (lineage === undefined) {
        log('dispatch.lineageCorrupt', { dispatchId: record.id, followUpOf: record.followUpOf })
        throw new BotRoomsError('invalidRequest', `the follow-up chain of ${record.id} is broken (a missing, cyclic or too deep followUpOf); repair the records`)
      }
      const { first, round } = lineage
      // N5: the named round's round number is the chain's length, so the next one is `round + 1`.
      if (round >= max) throw new BotRoomsError('FollowUpLimit', `this task already has ${String(round)} rounds (limit ${String(max)}); start a new task`)
      if (!repoAllowed(first.repo, room.defaultWorkingDir, bot.workingDirs)) throw new BotRoomsError('NotYourRepo', first.repo)
      // The Orca guard of `dispatch.start`, on the inherited item, before anything is cancelled (L14).
      if (record.itemId !== undefined) {
        const item = deps.itemOf(record.itemId)
        if (item === undefined) throw new BotRoomsError('ItemNotFound', record.itemId)
        if (item.ownerId !== record.botId) throw new BotRoomsError('NotOwner', record.itemId)
        if (item.roomId !== record.roomId) throw new BotRoomsError('invalidRequest', 'item_id belongs to another room; pass that room as room_id')
      }
      if (deps.openWorker === undefined) throw new BotRoomsError('BackendUnavailable', `agent kind '${bot.agent.kind}' cannot run workers`)
      // L33 (R2): `resume` needs the tip's stored session id (R3). A tip without one — opened before ids were recorded, failed open, or a
      // backend without ids — opens `fresh` and the answer says so; decided here, before the cancel, so the fallback itself has no side effect.
      const resumeSessionId = record.worker.sessionId
      const mode: FollowUpMode = input.mode === 'resume' && resumeSessionId !== undefined ? 'resume' : 'fresh'
      if (input.mode === 'resume' && mode === 'fresh') log('dispatch.followUpResumeSkipped', { dispatchId: record.id, reason: 'no session id' })
      if (lineageLocks.has(first.id)) throw new BotRoomsError('invalidRequest', 'a follow-up of this lineage is already starting')
      lineageLocks.add(first.id)
      let reserved: string | undefined
      let claim: string | undefined
      try {
        // Recomputed under the lock: a concurrent revision that won has moved the tip (N3).
        const tip = tipOf(internals.table.list(), first)
        if (tip.id !== record.id) throw new BotRoomsError('invalidRequest', `${record.id} is not the latest round of its task; revise ${tip.id} instead`)
        const full = poolRefusal(record.botId, tip.id)
        if (full !== undefined) throw new BotRoomsError('TooManyWorkers', full)
        if (!existsSync(first.worktreePath)) throw new BotRoomsError('WorktreeFailed', `round 1's worktree ${first.worktreePath} is gone; start a new task`)
        // The pool slot and the worktree are taken in the same synchronous step as the checks, before the cancel: the cancelled tip
        // frees its own slot at its first write, so a `start` landing in the cancel's teardown or the retire wait would otherwise
        // leave the tip cancelled with no new round (L8); and round 1's `start`, if its open is still to fail, must not give the
        // worktree back under the new round (N2).
        const id = newId('disp')
        internals.reservedSlots.set(id, record.botId)
        reserved = id
        internals.claimed.add(tip.id)
        claim = tip.id
        // D4: a running tip is cancelled silently (no 009 receipt); its work, committed or not, stays in the worktree.
        let outlived: boolean
        if (tip.state === 'running') {
          // L13 (c): bounded like the retire wait, and here rather than in `cancelDispatch` (shared with cancelRoom / cancelBot,
          // which design 002 keeps from waiting on a slow open).
          const openTimedOut = await waitBounded(tip.id, openingOf(tip.id), 'open')
          await cancelBounded(tip.id, `${FOLLOW_UP_CANCEL_REASON} ${String(round + 1)}`)
            .catch((error: unknown) => {
              // L11: the tip settled itself meanwhile — its own outcome stands, the new round opens all the same.
              if (error instanceof BotRoomsError && error.code === 'AlreadyReported') {
                log('dispatch.followUpTipSettled', { dispatchId: tip.id, state: internals.table.get(tip.id)?.state })
                return
              }
              log('dispatch.followUpFailed', { dispatchId: tip.id, stage: 'cancel', reason: String(error) })
              throw error
            })
          // The open was waited for above (bounded): only the execution's end is left to wait for.
          outlived = (await waitBounded(tip.id, internals.retiring.get(tip.id), 'retire')) || openTimedOut
        } else {
          // A settled tip may still be opening (cancelled from the card during a slow spawn): its stray is the re-check's to cancel.
          const retireTimedOut = await waitBounded(tip.id, internals.retiring.get(tip.id), 'retire')
          const openTimedOut = await waitBounded(tip.id, openingOf(tip.id), 'open')
          outlived = retireTimedOut || openTimedOut
        }
        // L31 (R2): two live sessions cannot share one transcript, so a `resume` whose predecessor may still be running is refused
        // instead of opened — after the D4 cancel, which must precede the wait; the tip stays cancelled and is retried as is.
        // A `fresh` round only shares the worktree (L13) and opens anyway.
        if (outlived && mode === 'resume') {
          throw lateRefusal('retire', 'invalidRequest', tip.id, `the previous round's process has not exited within ${String(retireWaitMs)} ms; try again`)
        }
        // Re-read after the cancel's teardown (seconds on cli-acp): `cancelBot` walks the running records only, and by then the tip
        // is settled while the new round does not exist yet — a bot removed in that window must not get a round of its own.
        if (deps.storage.rooms.get(record.roomId) === undefined) throw lateRefusal('recheck', 'RoomNotFound', record.roomId)
        if (deps.bots.get(record.botId) === undefined) throw lateRefusal('recheck', 'BotNotFound', record.botId)
        // §4.1 ⑤ (R2): the brief by mode — `fresh` points at the tip and lets the worker fetch the rest; `resume` only has to
        // deliver the revision to a session that already holds its task. A resumed round gets the pointer brief as its fallback too.
        const nextRound = round + 1
        const freshBrief = followUpBrief({ round: nextRound, max, prevDispatchId: tip.id, revision })
        // The mode that ran is the backend's to say (L29–L34): `openRound` collects it through `WorkerInput.onSession`.
        const opened = await internals.openRound({
          id, bot, roomId: record.roomId, repo: first.repo, branch: first.branch, worktreePath: first.worktreePath, baseCommit: first.baseCommit,
          task: revision,
          brief: mode === 'resume' ? revisionBrief({ round: nextRound, max, revision }) : freshBrief,
          itemId: record.itemId, followUpOf: tip.id, ownsWorktree: false,
          ...(mode === 'resume' ? { resumeSessionId, freshBrief } : {}),
        })
        log('dispatch.followUp', { dispatchId: id, followUpOf: tip.id, round: nextRound, mode: opened.mode })
        return opened
      } finally {
        // Whatever was thrown, the lineage is not left locked, a slot reserved or a worktree claimed (L7, L15). A successor record
        // that was written keeps the worktree claimed durably (`openRound` checks it too).
        if (reserved !== undefined) internals.reservedSlots.delete(reserved)
        if (claim !== undefined) internals.claimed.delete(claim)
        lineageLocks.delete(first.id)
      }
    },

    /** Design 010 §4.2 (D3, L22): the caller's own previous round only; undefined for round 1 or a missing predecessor, never thrown for a failing git. */
    async previousRound(dispatchId) {
      const record = internals.table.get(dispatchId)
      if (record === undefined || record.followUpOf === undefined) return undefined
      const prev = internals.table.get(record.followUpOf)
      if (prev === undefined) {
        log('dispatch.lineageCorrupt', { dispatchId, followUpOf: record.followUpOf })
        return undefined
      }
      const card = prev.progressPostId === undefined ? undefined : deps.storage.posts.get(prev.roomId, prev.progressPostId)?.card
      const lastSteps = (card?.type === 'worker' ? card.steps ?? [] : [])
        .slice(-LIMITS.workerReceiptStepsMax)
        .map((step) => cutTailAtCodeUnits(step.text, LIMITS.workerReceiptStepMax))
      return {
        round: lineageOf(lookup, prev.id, max)?.round ?? 1,
        task: prev.task,
        state: prev.state,
        // A D4 cancel leaves the host's template in `reason`; that is not the previous worker's report.
        report: isFollowUpCancel(prev.reason) ? undefined : prev.reason,
        lastSteps,
        commits: await commitsOf(record),
        branch: prev.branch,
        baseCommit: prev.baseCommit,
      } satisfies PreviousRound
    },
  }
}
