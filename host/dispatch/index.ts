/**
 * host/dispatch (design 3.4 `DispatchFacade`, I8, ADR-9, C18; F10–F14): table `dispatches`, the
 * worker pool (3 / bot, 8 global), the progress card (coalesced ≥ 1 s per card through the system
 * `card-patch` command) and the once-only `worker_done`. Workers are opened through
 * `BotBackend.openWorker`; the worktree through the `GitWorktree` port (git subprocess adapter).
 *
 * Lifecycle beyond the happy path: an open failure fails the dispatch before any worker exists
 * (F3 / F4 shape); the F12 budget (`LIMITS.workerRunMaxMs`) is this module's timer — on expiry the
 * worker is cancelled, the dispatch is `failed` and the card `terminated`; a worker whose run ends
 * without a report (sink `onStatus` idle / error, `ports.ts` `WorkerInput.sink`) becomes `unknown`
 * (F14) and a human decides. `worker_done` for a dispatch linked to an item appends a `commented`
 * event that owes the item owner a wake (ADR-8 mail pump), so the bot continues after its worker.
 *
 * Design 009 (link 2): a settlement that is not a success — the F12 budget, a run that ended without a report, a
 * failed `worker_done`, the human's cancel, a restart — also tells the dispatch's bot through the rooms executor
 * (`worker-failed` → a `worker_failed` receipt turn, DW3); the failed item event stays in the item's history but owes no
 * mail (DW4). A dispatch that never started (failOpen) and a structural cancel (room removed / cleared, bot removed)
 * tell nobody: the first error already reached the bot's own call, the second has nobody left to tell.
 *
 * Worker permission requests (product rule, `DECISIONS.md` B): a worker cannot ask a question, but a
 * permission request reaches the room as an approval card attached to the dispatch (the `approval-requested`
 * command with `dispatchId`); the Promise returned to the adapter is resolved by `resolveApproval` when the
 * human decides (`approval.decide` → `approval-resolved`), and `cancelled` the moment the dispatch settles,
 * is cancelled, times out or the plugin unloads — never left hanging. The allowlist (`approval.isAllowed`)
 * is read by the adapter before raising, shared with turn cards.
 *
 * Design 010 (follow-up rounds, `./follow-up.ts`): a round's record may settle while its execution is still in the worktree,
 * so `releaseWorker` keeps the session's `ended` in `retiring` and an open in flight is registered in `openings` — the two
 * tables the follow-up path waits for, each bounded by `workerRetireWaitMs`, before it cancels a tip still being spawned and
 * before it opens the new round in the same worktree. A round 1 whose record settled while it was being opened gives its
 * worktree back — unless a follow-up has taken the worktree over for the next round (`claimed`, N2). `start`'s tail is
 * `openRound`, shared with the follow-up path through the `FollowUpInternals` seam.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { ApprovalOutcome } from '../../shared/protocol/enums.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import { repoAllowed, roundOf, roundTitleOf, validateWorkerDone, type FollowUpMode, type FollowUpOpened, type OpenWork, type WorkerDoneInput, type WorkerReceiptOutcome } from '../../shared/domain/index.ts'
import type { BotsFacade, DispatchFacade, ItemEventInput } from '../facade.ts'
import { newId } from '../ids.ts'
import type { ApprovalRequest, BotBackendInput, GitWorktree, ProgressStep, WorkerInput, WorkerSession } from '../ports.ts'
import { toDispatch, type DispatchRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'
import type { ShellRunner } from '../tools/shell.ts'
import { realpathDeep } from '../worktree-paths.ts'
import { createFollowUp, type FollowUpInternals, type RoundInput } from './follow-up.ts'
import { createDispatchWorktreeLifecycle, watchCancelResidual } from './worktrees.ts'

export interface DispatchDeps {
  readonly storage: Pick<Storage, 'dispatches' | 'rooms' | 'posts'>
  readonly bots: Pick<BotsFacade, 'get'>
  readonly worktree: GitWorktree | undefined
  /** `BotBackend.openWorker` for the bot's agent kind; undefined = the backend cannot run workers. */
  readonly openWorker: ((input: BotBackendInput, worker: WorkerInput) => Promise<WorkerSession>) | undefined
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  /** Appends the `worker_done` event to the linked item and owes its owner a wake (late-bound: items is built after dispatch). */
  readonly noteItem?: ((itemId: string, event: ItemEventInput) => Promise<unknown>) | undefined
  /**
   * Design 009 DW4: the item a dispatch is linked to, for `start`'s Orca guard (the tool path's rule, now on the module
   * face for the CLI too). Late-bound like `noteItem`; the owner must be the dispatching bot because a failed worker's
   * event owes no mail — only its receipt turn wakes the bot.
   */
  readonly bindingOf?: ((botId: string, roomId: string) => import('../../shared/domain/index.ts').ItemBinding) | undefined
  readonly itemOf: (itemId: string) => { readonly ownerId: string; readonly roomId: string } | undefined
  /** F12 budget; default `LIMITS.workerRunMaxMs` (tests inject a short one). */
  readonly workerRunMaxMs?: number | undefined
  /** Design 010 D5: rounds one follow-up lineage may have; default `LIMITS.workerFollowUpRoundsMax`. */
  readonly followUpRoundsMax?: number | undefined
  /** Design 010 §4.2: `previousRound` runs `git log` in the lineage's worktree (absent → no commits, logged); `host/app` passes `AppOptions.shell`. */
  readonly shell?: ShellRunner | undefined
  /** Design 010 L13: how long a follow-up waits for the previous round's execution to end; default `LIMITS.workerRetireWaitMs` (tests inject a short one). */
  readonly workerRetireWaitMs?: number | undefined
  /**
   * Design 011 N12: the session worktree of (bot, room) — the row's `worktreePath`, root of the worktree. With a value
   * a dispatch's default repository is it (not the human's room directory, so the worker branches from what the bot
   * has committed); the worker's own worktree is still placed under the MAIN repository root, a sibling of the session's
   * (`GitWorktree.prepare`), so the session's removal never takes the worker's directory with it. Absent = no worktree,
   * today's default. Read from the `backends` row at every start (S4 wires it).
   */
  readonly sessionWorktreeOf?: ((botId: string, roomId: string) => string | undefined) | undefined
  /**
   * Design 011 N12: every session worktree path the rows know (any bot, any room). An explicit `repo` inside one of them is
   * `NotYourRepo` — the nested worktree would vanish with the session's `remove --force` yet stay in the repository's list.
   */
  readonly sessionWorktreesOf?: (() => readonly string[]) | undefined
  readonly now?: (() => number) | undefined
  readonly retry?: RetryOptions | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface DispatchModule extends DispatchFacade {
  /** I6 close guard: live worker state of an item. */
  openWorkOf(itemId: string): OpenWork
  /**
   * A human ends a `running` dispatch (the worker card's 「取消派工」): the F12 settlement by hand — the dispatch
   * is `failed` with the reason and the card `terminated`, then the worker is cancelled (nothing is reported for it)
   * and the bot is told through its receipt turn (design 009 DW3 / WF5). Throws UnknownDispatch / AlreadyReported.
   */
  cancel(dispatchId: string, reason?: string | undefined): Promise<void>
  /**
   * Design 002 R4: every `running` dispatch of the room is ended the same way (the record is `failed`,
   * the card `terminated`, the worker cancelled), but silently — the bot is not told (design 009 DW3 / WF8: the room
   * is going or was just cleared); the records stay for R5 to delete. A cancel that lost the race to a report is
   * logged, never thrown.
   */
  cancelRoom(roomId: string, reason?: string): Promise<void>
  /** Design 002 B3: the same for every `running` dispatch of the bot. */
  cancelBot(botId: string): Promise<void>
  /**
   * Design 002 startup step 0: deletes every dispatch whose `roomId` is not in the set and releases
   * its worker, budget timer and pending approvals. Returns the number of records deleted. Only `has`
   * is read, when a record is judged (the startup sweep passes a live view of the `rooms` table).
   */
  purgeOrphans(roomIds: Pick<ReadonlySet<string>, 'has'>): Promise<number>
  /** 5.3: `running` records with no live worker after a restart become `unknown` (F14) and their bots are told (design 009 WF6). */
  recover(): Promise<void>
  /**
   * The human's decision on a worker's approval card (`approval-resolved` with `dispatchId`): resolves the
   * Promise the adapter awaits, exactly once. A callId the settlement already answered is a no-op — the
   * command then only lands the card patch (`UnknownApproval` was thrown by `approval.take` before, if any).
   */
  resolveApproval(callId: string, outcome: ApprovalOutcome): Promise<void>
  dispose(): Promise<void>
}

/** One pending worker permission request: the Promise the adapter awaits, by card id. */
interface WorkerApproval {
  readonly resolve: (outcome: ApprovalOutcome) => void
  readonly dispatchId: string
  readonly promise: Promise<ApprovalOutcome>
}

/** At most this many pending approval cards per dispatch: every one is a post, and the adapter's own per-run bound is the same figure. */
const APPROVALS_PER_WORKER_MAX = 64

export function createDispatch(deps: DispatchDeps): DispatchModule {
  const table = deps.storage.dispatches
  const now = deps.now ?? (() => Date.now())
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const log = deps.log ?? (() => undefined)
  const workerRunMaxMs = deps.workerRunMaxMs ?? LIMITS.workerRunMaxMs
  const followUpRoundsMax = deps.followUpRoundsMax ?? LIMITS.workerFollowUpRoundsMax
  const workerRetireWaitMs = deps.workerRetireWaitMs ?? LIMITS.workerRetireWaitMs
  const workers = new Map<string, WorkerSession>()
  /** Pending worker permission requests by card id (process memory like the turns resolvers). */
  const approvals = new Map<string, WorkerApproval>()
  /** F12 budget per live worker; cancels the worker and fails the dispatch with a `terminated` card. */
  const budgets = new Map<string, ReturnType<typeof setTimeout>>()
  /** Progress coalescing (design 4.3): steps buffered per card, flushed at most once per second. */
  const buffered = new Map<string, ProgressStep[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** The flush in flight per dispatch (see `flush`). */
  const flushing = new Map<string, Promise<void>>()
  /**
   * Pool slots taken by a `start` that has not written its record yet (the `git worktree add`
   * await): the record count alone is check-then-act, so concurrent starts could both pass 3 / bot
   * and 8 global. Released when the record exists (running or failed) or the start gave up.
   */
  const reservedSlots = new Map<string, string>()
  // A new worker already blocks reclamation and cancellation while git prepares its worktree.
  const pendingItems = new Map<string, string>()
  /**
   * Design 010 L13 (c): per dispatch, a promise settled with the session once it is registered, and rejected only after a
   * stray session was cancelled or the record failed open. Set in the same synchronous step as the record's creation, so a
   * reader that finds the record `running` always finds this entry too and never proceeds while the worktree is still being
   * handed to a worker (or taken back from one).
   */
  const openings = new Map<string, Promise<WorkerSession>>()
  /** Design 010 L13 (a): settled records whose execution has not ended yet (`WorkerSession.ended`); a follow-up round waits for it before opening in the same worktree. */
  const retiring = new Map<string, Promise<void>>()
  /** Design 010 N2: the tips whose worktree a follow-up has taken over; round 1's failed open must not give it back meanwhile. */
  const claimed = new Set<string>()
  /** #4: worktree cleanup shared by every close trigger (final settlement, room / bot deletion, purge, startup recovery). */
  const lineageWorktrees = createDispatchWorktreeLifecycle({
    worktree: deps.worktree, log, recordOf: (id) => table.get(id), maxRounds: followUpRoundsMax,
  })
  const cleanupWorktree = lineageWorktrees.cleanup
  const closeLineageIfComplete = lineageWorktrees.closeLineage

  const requireRunning = (dispatchId: string): DispatchRecord => {
    const record = table.get(dispatchId)
    if (record === undefined) throw new BotRoomsError('UnknownDispatch', dispatchId)
    if (record.state !== 'running') throw new BotRoomsError('AlreadyReported', `${dispatchId} is ${record.state}`)
    return record
  }

  /**
   * One card-patch per flush, serialized per dispatch: a timer flush still awaiting its executor
   * slot and a `report()` flush would otherwise read the same card steps and the later patch would
   * overwrite the earlier one (progress lines lost). The second flush reads the card only after the
   * first patch has been applied (the enqueue resolves when the executor ran it).
   */
  function flush(dispatchId: string): Promise<void> {
    const run = (flushing.get(dispatchId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const timer = timers.get(dispatchId)
        if (timer !== undefined) clearTimeout(timer)
        timers.delete(dispatchId)
        const steps = buffered.get(dispatchId) ?? []
        buffered.delete(dispatchId)
        const record = table.get(dispatchId)
        if (record === undefined || record.progressPostId === undefined) return
        const card = deps.storage.posts.get(record.roomId, record.progressPostId)?.card
        const existing = card?.type === 'worker' ? card.steps ?? [] : []
        await deps.enqueueSystem(record.roomId, {
          type: 'card-patch', roomId: record.roomId, postId: record.progressPostId,
          patch: { steps: [...existing, ...steps.map((step) => ({ ...step }))] },
        })
      })
    flushing.set(dispatchId, run.then(() => undefined, () => undefined))
    return run
  }

  const scheduleFlush = (dispatchId: string): void => {
    if (timers.has(dispatchId)) return
    const timer = setTimeout(() => { void flush(dispatchId).catch((error: unknown) => { console.error(`bot-rooms.dispatch: progress flush failed: ${String(error)}`) }) }, LIMITS.progressCoalesceMs)
    timer.unref?.()
    timers.set(dispatchId, timer)
  }

  /**
   * Never fatal (WF12): a refused patch — the system queue is full, the plugin is disposed — is the log's, so the
   * approval patches, the receipt and the worker cancel that follow a settlement still run; the human then has the
   * card's last state and the receipt's own refusal in the log.
   */
  async function settleCard(record: DispatchRecord, state: 'done' | 'failed' | 'terminated' | 'unknown'): Promise<void> {
    if (record.progressPostId === undefined) return
    await deps.enqueueSystem(record.roomId, { type: 'card-patch', roomId: record.roomId, postId: record.progressPostId, patch: { state } })
      .catch((error: unknown) => { log('dispatch.cardPatchFailed', { dispatchId: record.id, state, reason: String(error) }) })
  }

  const releaseWorker = (dispatchId: string): void => {
    const timer = budgets.get(dispatchId)
    if (timer !== undefined) clearTimeout(timer)
    budgets.delete(dispatchId)
    const session = workers.get(dispatchId)
    workers.delete(dispatchId)
    // Design 010 L13 (a): the record is settled, the execution may not be; a follow-up round waits on `ended` here (bounded).
    if (session?.ended !== undefined) {
      const ended = session.ended
      retiring.set(dispatchId, ended)
      void ended.then(() => { retiring.delete(dispatchId) }, () => { retiring.delete(dispatchId) })
    }
  }

  /**
   * A worker's permission request (sink `onApproval`) → an approval card attached to the dispatch. Fail closed:
   * no live `running` dispatch (settled, cancelled, unknown after a restart) → `unavailable`, never a card. The card
   * id is scoped by the dispatch id, so two workers never share a card; the adapter's tool call id only names the
   * call inside it. A repeated request for the same call waits on the first decision (one card per call).
   */
  function raiseApproval(dispatchId: string, request: ApprovalRequest): Promise<ApprovalOutcome> {
    const record = table.get(dispatchId)
    if (record === undefined || record.state !== 'running') return Promise.resolve('unavailable' as const)
    const callId = request.callId.length > 0 ? `${dispatchId}#${request.callId}` : newId('call')
    const standing = approvals.get(callId)
    if (standing !== undefined) return standing.promise
    if ([...approvals.values()].filter((entry) => entry.dispatchId === dispatchId).length >= APPROVALS_PER_WORKER_MAX) {
      log('dispatch.approvalRefused', { dispatchId, toolName: request.toolName, reason: `more than ${String(APPROVALS_PER_WORKER_MAX)} pending approval cards for one worker` })
      return Promise.resolve('unavailable' as const)
    }
    let decide: (outcome: ApprovalOutcome) => void = () => undefined
    const promise = new Promise<ApprovalOutcome>((resolve) => { decide = resolve })
    approvals.set(callId, { resolve: decide, dispatchId, promise })
    void deps.enqueueSystem(record.roomId, {
      type: 'approval-requested', roomId: record.roomId, callId, turnOpId: '', botId: record.botId, dispatchId,
      request: { toolName: request.toolName, ...(request.reason === undefined ? {} : { reason: request.reason }) },
    }).catch((error: unknown) => {
      // No card came out: the adapter is answered now (never a hang), and the failure is the log's to show.
      log('dispatch.approvalCardFailed', { dispatchId, callId, reason: String(error) })
      const entry = approvals.get(callId)
      if (entry !== undefined) {
        approvals.delete(callId)
        entry.resolve('unavailable')
      }
    })
    return promise
  }

  /**
   * Every pending permission request of the dispatch is answered `cancelled` (F9 for workers): the adapter denied the
   * child when its run ended, this releases the card side. The resolvers are answered synchronously (the settlement's
   * own awaits must not delay the child's answer); the returned Promise is the card patches — enqueued per call with
   * `notify`, nothing on unload (there is no executor left then).
   */
  const cancelApprovalsOf = (dispatchId: string, notify: { readonly roomId: string } | undefined): Promise<void> => {
    const patches: Promise<unknown>[] = []
    for (const [callId, entry] of [...approvals]) {
      if (entry.dispatchId !== dispatchId) continue
      approvals.delete(callId)
      entry.resolve('cancelled')
      if (notify !== undefined) {
        patches.push(deps.enqueueSystem(notify.roomId, { type: 'approval-resolved', roomId: notify.roomId, callId, outcome: 'cancelled', dispatchId })
          .catch((error: unknown) => { log('dispatch.approvalCancelFailed', { dispatchId, callId, reason: String(error) }) }))
      }
    }
    return Promise.all(patches).then(() => undefined)
  }

  /**
   * Design 009 §4.2 ① (DW3 / DW7): the settlement that won tells the dispatch's bot, through the rooms executor
   * (`worker-failed`, the system queue the card patch takes; the receipt turn and its post are reserved there). Never
   * throws: a rejected enqueue (WF12) or a handler that failed on its post (WF13) is the log's — the record is settled.
   */
  const notifyReceipt = async (record: DispatchRecord, outcome: WorkerReceiptOutcome | undefined): Promise<void> => {
    if (outcome === undefined) return
    try {
      await deps.enqueueSystem(record.roomId, {
        type: 'worker-failed', roomId: record.roomId, dispatchId: record.id, botId: record.botId,
        ...(record.progressPostId === undefined ? {} : { cardPostId: record.progressPostId }), outcome,
        // Design 010 §6 分歧八: a follow-up round's receipt names its round and the chain's root task, so a short revision is still told apart.
        task: `${roundTitleOf(record, (id) => table.get(id), followUpRoundsMax)}${record.task}`,
      })
    } catch (error) {
      log('dispatch.receiptFailed', { dispatchId: record.id, code: error instanceof BotRoomsError ? error.code : error instanceof Error ? error.name : 'Error', error: String(error) })
    }
  }

  /**
   * Ends a `running` dispatch outside `report`; a dispatch that already settled is left alone (I8). The state is checked
   * again *inside* the write (the domain write chain serialises it): two settlements that both saw `running` before their
   * flush await — the F12 timer and a status landing at the same moment — must not overwrite each other's record and
   * leave a card in the other state; the second one is a logged no-op. `receipt` names the outcome the bot is told
   * (undefined = a silent path, DW3); only the winning settlement reaches it.
   */
  const settleWithoutReport = async (dispatchId: string, state: 'failed' | 'unknown', reason: string, card: 'terminated' | 'unknown', receipt: WorkerReceiptOutcome | undefined = undefined): Promise<void> => {
    const current = table.get(dispatchId)
    if (current === undefined) return
    // The resolvers are answered here, before any await; their cards follow the settlement.
    const approvalPatches = cancelApprovalsOf(dispatchId, { roomId: current.roomId })
    if (current.state !== 'running') {
      await approvalPatches
      return
    }
    releaseWorker(dispatchId)
    await flush(dispatchId).catch((error: unknown) => { log('dispatch.progressFlushFailed', { dispatchId, reason: String(error) }) })
    let settled: DispatchRecord
    try {
      settled = await withStorageRetry(() => table.update(dispatchId, (record) => {
        if (record.state !== 'running') throw new BotRoomsError('AlreadyReported', `${dispatchId} is ${record.state}`)
        return { ...record, state, settledAt: now(), reason }
      }), retry)
    } catch (error) {
      if (!(error instanceof BotRoomsError) || error.code !== 'AlreadyReported') throw error
      log('dispatch.settleSkipped', { dispatchId, state, reason, current: table.get(dispatchId)?.state })
      await approvalPatches
      return
    }
    await settleCard(settled, card)
    await approvalPatches
    await notifyReceipt(settled, receipt)
    log('dispatch.settled', { dispatchId, state, reason })
  }

  /**
   * The cancel settlement shared by the human's `cancel` and the structural `cancelRoom` / `cancelBot` (design 009 DW3):
   * the same record, card and worker outcome; `receipt` decides whether the bot is told — only the human's own cancel
   * leaves a bot that can still be told (a removed room / bot cannot, a just-cleared room should not be woken).
   */
  const cancelDispatch = async (dispatchId: string, reason: string, receipt: WorkerReceiptOutcome | undefined): Promise<void> => {
    requireRunning(dispatchId)
    // Taken before the settlement: `settleWithoutReport` releases the worker (the map entry), the child must still be ended.
    const session = workers.get(dispatchId)
    await settleWithoutReport(dispatchId, 'failed', `cancelled by the human${reason === undefined || reason.trim().length === 0 ? '' : `: ${reason.trim()}`}`, 'terminated', receipt)
    if (session !== undefined) {
      await session.cancel('cancelled by the human').catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId, reason: String(error) }) })
      const record = table.get(dispatchId)
      if (record !== undefined) watchCancelResidual({ log, waitMs: workerRetireWaitMs, dispatchId, botId: record.botId, ended: session.ended })
    }
    // #4: the record / card are settled and the worker has been told — a closed lineage gives its worktree back after that.
    await closeLineageIfComplete(dispatchId)
  }

  /** `cancelRoom` / `cancelBot`: each `running` dispatch is ended silently, one failure never stops the rest. */
  const cancelRunning = async (pick: (record: DispatchRecord) => boolean, reason: string): Promise<void> => {
    for (const record of table.list().filter((entry) => entry.state === 'running' && pick(entry))) {
      await cancelDispatch(record.id, reason, undefined).catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId: record.id, reason: String(error) }) })
    }
  }

  /**
   * `start`'s tail (design 010 §4.1 ④, moved here unchanged) and the whole open of a follow-up round: record → worker card →
   * `openWorker` → the re-check → `workers.set` + the F12 budget. No guard that can refuse: every refusing guard of either
   * caller has run before, so a follow-up never cancels its tip only to refuse afterwards (L14). `ownsWorktree`: a round-1
   * open that fails gives its fresh worktree back; a follow-up shares round 1's and leaves it (N2).
   */
  const openRound = async (input: RoundInput): Promise<FollowUpOpened> => {
    const { id, bot, roomId } = input
    const at = now()
    const record: DispatchRecord = {
      id, roomId, botId: bot.id, ...(input.itemId === undefined ? {} : { itemId: input.itemId }), repo: input.repo, task: input.task, branch: input.branch,
      worktreePath: input.worktreePath, baseCommit: input.baseCommit, state: 'running', worker: { pid: undefined, sessionId: undefined },
      progressPostId: undefined, startedAt: at, followUpOf: input.followUpOf,
    }
    // Design 010 R2 / R3: the backend names the mode that ran before the open resolves and the worker's session id when it has
    // one (`WorkerInput.onSession`); until a backend says otherwise a round reads as `fresh`, which is also what a resume
    // that was never reported back is taken for — the port makes the report mandatory for a resume.
    let effective: FollowUpMode | undefined
    /** The latest `worker.sessionId` write; the one made during the open is awaited before the round is answered, so the answer carries the id. */
    let sessionIdWrite: Promise<void> | undefined
    // Registered before the record exists (L13 c): whoever can read the record `running` can also wait here. The entry settles
    // with the session once it is registered and is abandoned only after a stray session was cancelled or the record failed
    // open, so a waiter never opens the next round in a worktree this one is still being handed to or taken back from.
    let register: (session: WorkerSession) => void = () => undefined
    let abandon: (error: unknown) => void = () => undefined
    const registered = new Promise<WorkerSession>((resolve, reject) => { register = resolve; abandon = reject })
    // A waiter that already went past the bound no longer reads the rejection; it must not surface as unhandled.
    void registered.catch(() => undefined)
    openings.set(id, registered)
    // F3 / F4 shape: no worker may exist after a failed open, so the record and card fail first.
    const failOpen = async (reason: string): Promise<void> => {
      await withStorageRetry(() => table.update(id, (current) => ({ ...current, state: 'failed', settledAt: now(), reason })), retry)
      await settleCard(table.get(id) as DispatchRecord, 'failed')
      log('dispatch.failed', { dispatchId: id, reason })
      // #4: a failed open of the final allowed round settles a closed lineage — the shared worktree goes back here.
      await closeLineageIfComplete(id)
    }
    try {
      await withStorageRetry(() => table.create(id, record), retry)
      const postId = await deps.enqueueSystem(roomId, {
        type: 'worker-card', roomId, dispatchId: id, task: input.task, branch: input.branch, botId: bot.id,
      })
      // The room gate answers `undefined` for a room whose row went meanwhile (design 002 review B): no
      // card exists, so the dispatch fails open like one whose card write failed — never `"undefined"` as a post id.
      if (postId === undefined) throw new BotRoomsError('RoomNotFound', roomId)
      await withStorageRetry(() => table.update(id, (current) => ({ ...current, progressPostId: String(postId) })), retry)
      log('dispatch.start', { dispatchId: id, botId: bot.id, repo: input.repo, branch: input.branch, ...(input.followUpOf === undefined ? {} : { followUpOf: input.followUpOf }) })
      if (deps.openWorker === undefined) {
        await failOpen('no worker backend')
        throw new BotRoomsError('BackendUnavailable', `agent kind '${bot.agent.kind}' cannot run workers`)
      }
      let session: WorkerSession
      try {
        session = await deps.openWorker({ bot, cwd: input.worktreePath }, {
          worktreePath: input.worktreePath, task: input.brief, dispatchId: id, roomId,
          ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId, freshBrief: input.freshBrief }),
          onSession: ({ mode, sessionId }) => {
            effective = mode
            // R3: the id is the record's existing `worker.sessionId`, written here; `update` is read-modify-write, so a
            // settlement that lands meanwhile keeps its state and reason. A write that fails (or finds no record) is the log's.
            if (sessionId === undefined) return
            sessionIdWrite = table.update(id, (current) => ({ ...current, worker: { ...current.worker, sessionId } }))
              .then(() => undefined, (error: unknown) => { log('dispatch.sessionIdWriteFailed', { dispatchId: id, reason: String(error) }) })
          },
          sink: {
            // The run ended without a report: idle = the worker stopped, error = it crashed (F14).
            onStatus: (state) => {
              if (state.kind === 'open') return
              const reason = state.kind === 'idle' ? 'worker ended without worker_done' : `worker crashed: ${state.reason}`
              void settleWithoutReport(id, 'unknown', reason, 'unknown', 'unknown').catch((error: unknown) => { log('dispatch.settleFailed', { dispatchId: id, reason: String(error) }) })
                .then(() => closeLineageIfComplete(id)).catch(() => undefined)
            },
            // A worker cannot ask a question (the adapter denies it); a permission request becomes an approval card on this dispatch.
            onApproval: (request) => raiseApproval(id, request),
            onProgress: (step) => module.progress(id, step),
          },
        })
      } catch (error) {
        await failOpen(`worker open failed: ${error instanceof Error ? error.message : String(error)}`)
        throw error
      }
      // `openWorker` spawns a process and takes its time: the room or the bot may have been removed while it
      // ran (design 002), or a human's cancel settled the dispatch meanwhile (a structural cancel does not wait for
      // this open — design 002's removal returns at once). Their cancel only reaches a session that is registered
      // by then, so the worker that appears here belongs to nobody — it is cancelled before the catch below gives
      // its worktree back. The check and the registration share one synchronous step.
      const current = table.get(id)
      if (current === undefined || current.state !== 'running') {
        await session.cancel('dispatch removed').catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId: id, reason: String(error) }) })
        throw new BotRoomsError(current === undefined ? 'UnknownDispatch' : 'AlreadyReported', id)
      }
      workers.set(id, session)
      // Only now does the entry in `openings` settle: a follow-up waiting on it cancels a registered session, never a stray.
      register(session)
      // F12: the budget is ours, so the dispatch and its card settle even when the adapter only aborts its prompt.
      const timer = setTimeout(() => {
        // The worker is cancelled whatever the settlement ended in (a storage error that escaped it is logged like the sink path does).
        void (async () => {
          try {
            await settleWithoutReport(id, 'failed', `worker run exceeded ${String(workerRunMaxMs)} ms`, 'terminated', 'failed')
          } catch (error) {
            log('dispatch.settleFailed', { dispatchId: id, reason: String(error) })
          }
          await (workers.get(id) ?? session).cancel('timeout').catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId: id, reason: String(error) }) })
          await closeLineageIfComplete(id)
        })()
      }, workerRunMaxMs)
      timer.unref?.()
      budgets.set(id, timer)
      // An id the backend had at open time is on the record before the round is answered; one that lands later (a CLI's init
      // frame) is written the same way when it comes. After the registration on purpose: check and registration share one step.
      if (sessionIdWrite !== undefined) await sessionIdWrite
      const mode = effective ?? 'fresh'
      // L29–L34 (R2): a resume the backend could not restore opened a fresh session on the pointer brief; the answer says so.
      if (input.resumeSessionId !== undefined && mode === 'fresh') log('dispatch.followUpResumeFallback', { dispatchId: id, followUpOf: input.followUpOf })
      return { dispatch: toDispatch(table.get(id) as DispatchRecord), mode } satisfies FollowUpOpened
    } catch (error) {
      // Anything that failed after the record existed leaves no `running` record without a budget: the
      // card enqueue and the progressPostId write fail the dispatch too, and a dispatch whose worker
      // never ran gives its worktree back (nothing was produced in it) — unless the worktree is a lineage's (design 010).
      if (table.get(id)?.state === 'running') await failOpen(`dispatch start failed: ${error instanceof Error ? error.message : String(error)}`)
      abandon(error)
      // The worktree goes back only when nobody has taken it over: a follow-up that opened the next round in it holds the
      // claim while it runs, and its written successor record says the same durably once it has returned (N2 — the remove is `--force`).
      const takenOver = claimed.has(id) || table.list().some((other) => other.followUpOf === id)
      if (input.ownsWorktree && !takenOver && deps.worktree !== undefined) {
        await cleanupWorktree(input.worktreePath, { dispatchId: id })
      }
      throw error
    } finally {
      openings.delete(id)
    }
  }

  // Design 010 §3: the seam through which `follow-up.ts` reaches this module's closures — and the only one.
  const internals: FollowUpInternals = { table, cancelDispatch, openRound, reservedSlots, openings, retiring, claimed }
  const follow = createFollowUp(internals, deps)

  const module: DispatchModule = {
    get: (dispatchId) => {
      const record = table.get(dispatchId)
      return record === undefined ? undefined : toDispatch(record)
    },
    list: (botId) => table.list().filter((record) => botId === undefined || record.botId === botId).map(toDispatch),
    followUp: follow.followUp,
    previousRound: follow.previousRound,

    async start(botId, input) {
      const bot = deps.bots.get(botId)
      if (bot === undefined) throw new BotRoomsError('BotNotFound', botId)
      const room = deps.storage.rooms.get(input.roomId)
      if (room === undefined) throw new BotRoomsError('RoomNotFound', input.roomId)
      // Design 003 N4: the room's working directory first, then the bot's own first directory. Design 011 N12: the session's
      // worktree root comes first — the worker branches from what the bot has committed in its own copy, not from the human's
      // directory; under the sub-path variant it is the root too (`git worktree add` needs the repository, not a sub-directory).
      // The base is this repo's HEAD; the worker's directory is placed under the main repository root (`prepare`), beside
      // the session's copy — the explicit-repo exclusion below is what keeps a session worktree from being a placement.
      const repo = input.repo ?? deps.sessionWorktreeOf?.(botId, input.roomId) ?? room.defaultWorkingDir ?? bot.workingDirs[0]
      if (repo === undefined) throw new BotRoomsError('NoDefaultWorkingDir', input.roomId)
      // An explicit repo is the bot's to choose among its own directories and the room's.
      // An explicit repo must be the room's directory or below it, or one of the bot's own directories or below it (N4, relaxed 2026-12-18),
      // and never inside a session worktree (design 011 N12). Every side realpath'ed: the row's worktree paths are realpaths
      // (`--show-toplevel`), while the model may spell the same directory through a symlink (macOS `/tmp`, a linked repo).
      if (input.repo !== undefined) {
        const real = realpathDeep
        const allowed = repoAllowed(
          real(input.repo),
          room.defaultWorkingDir === undefined ? undefined : real(room.defaultWorkingDir),
          bot.workingDirs.map(real),
          (deps.sessionWorktreesOf?.() ?? []).map(real),
        )
        if (!allowed) throw new BotRoomsError('NotYourRepo', input.repo)
      }
      // Design 009 DW4 (the tool path's Orca rule, `host/tools/botTools.ts`, now for every caller): a failed worker's item
      // event owes no mail, so the item's owner must be the bot the receipt turn goes to; an item of another room is a wrong argument.
      const binding = input.itemId === undefined ? deps.bindingOf?.(botId, input.roomId) : undefined
      if (binding?.kind === 'item') input = { ...input, itemId: binding.itemId }
      if (input.itemId !== undefined) {
        const item = deps.itemOf(input.itemId)
        if (item === undefined) throw new BotRoomsError('ItemNotFound', input.itemId)
        if (item.ownerId !== botId) throw new BotRoomsError('NotOwner', input.itemId)
        if (item.roomId !== input.roomId) throw new BotRoomsError('invalidRequest', 'item_id belongs to another room; pass that room as room_id')
      }
      const live = table.list().filter((record) => record.state === 'running')
      const liveForBot = live.filter((record) => record.botId === botId).length + [...reservedSlots.values()].filter((owner) => owner === botId).length
      if (liveForBot >= LIMITS.workersPerBotMax) throw new BotRoomsError('TooManyWorkers', `${botId} >= ${LIMITS.workersPerBotMax}`)
      if (live.length + reservedSlots.size >= LIMITS.workersGlobalMax) throw new BotRoomsError('TooManyWorkers', `global >= ${LIMITS.workersGlobalMax}`)
      if (deps.worktree === undefined) throw new BotRoomsError('WorktreeFailed', 'no git worktree backend is configured')
      const id = newId('disp')
      if (binding && binding.kind !== 'item') log('dispatch.linkSkipped', { dispatchId: id, reason: binding.kind })
      if (input.itemId !== undefined) pendingItems.set(id, input.itemId)
      const branch = `bot-rooms/${id}`
      // The pool slot is taken in memory before the first await; the record only counts once it exists.
      reservedSlots.set(id, botId)
      let prepared: Awaited<ReturnType<GitWorktree['prepare']>> | undefined
      let entered = false
      try {
        // F10 / F11: a failing `git worktree add` fails the dispatch before any record, card or worker exists.
        prepared = await deps.worktree.prepare(repo, branch)
        // Design 002: this module is reached from the bot tools and the CLI, not through the room gate, and
        // `git worktree add` takes seconds — the room or the bot may have been removed meanwhile (their
        // R4 / B3 cancel only the dispatches that exist by then). Read again before any record exists, so a
        // removed room or bot never gets a `running` record nor a worker; the catch below gives the worktree back.
        if (deps.storage.rooms.get(input.roomId) === undefined) throw new BotRoomsError('RoomNotFound', input.roomId)
        if (deps.bots.get(botId) === undefined) throw new BotRoomsError('BotNotFound', botId)
        // From here every failure is `openRound`'s to fail open, and the worktree is given back there.
        entered = true
        // A round 1 never resumes: the mode `openRound` answers is `fresh` by construction, and only the dispatch is the caller's.
        return (await openRound({
          id, bot, roomId: input.roomId, repo, branch, worktreePath: prepared.path, baseCommit: prepared.baseCommit,
          task: input.task, brief: input.task, itemId: input.itemId, followUpOf: undefined, ownsWorktree: true,
        })).dispatch
      } catch (error) {
        // A start that failed before `openRound` (`prepare` itself, or the second read of the room / the bot above) leaves
        // one thing behind: the worktree. It goes back here, once — a record check would not do: a removal may have purged the record meanwhile.
        if (!entered && prepared !== undefined) {
          await cleanupWorktree(prepared.path, { dispatchId: id })
        }
        throw error
      } finally {
        pendingItems.delete(id)
        reservedSlots.delete(id)
      }
    },

    async report(dispatchId, workerDone: WorkerDoneInput) {
      const record = requireRunning(dispatchId)
      const validation = validateWorkerDone(workerDone)
      if (!validation.ok) throw new BotRoomsError(validation.code, workerDone.subject)
      const state = validation.outcome === 'succeeded' ? 'succeeded' : 'failed'
      await flush(dispatchId)
      // Same guard as `settleWithoutReport`: a settlement that landed during the flush await is not overwritten.
      await withStorageRetry(() => table.update(dispatchId, (current) => {
        if (current.state !== 'running') throw new BotRoomsError('AlreadyReported', `${dispatchId} is ${current.state}`)
        return { ...current, state, settledAt: now(), reason: workerDone.body || undefined }
      }), retry)
      await settleCard(record, validation.outcome === 'succeeded' ? 'done' : 'failed')
      await cancelApprovalsOf(dispatchId, { roomId: record.roomId })
      releaseWorker(dispatchId)
      // Design 009 DW4: a failed worker wakes its bot through the receipt turn, not through the item's mail (one wake, one envelope); success keeps the pump.
      await notifyReceipt(record, state === 'failed' ? 'failed' : undefined)
      // #4: the settlement is written (record, card, receipt) — a final allowed round closes its lineage and gives the worktree back.
      await closeLineageIfComplete(dispatchId)
      log('dispatch.done', { dispatchId, state })
      if (record.itemId !== undefined && deps.noteItem !== undefined) {
        try {
          await deps.noteItem(record.itemId, {
            kind: 'commented',
            data: { note: `worker ${state}: ${workerDone.subject}`, dispatchId, outcome: state, subject: workerDone.subject, ...(workerDone.body === '' ? {} : { body: workerDone.body }) },
            mail: state === 'succeeded',
          })
        } catch (error) {
          // The dispatch is settled (I8); the wake is the part that failed, so the human sees it in the room.
          log('dispatch.itemNoteFailed', { dispatchId, itemId: record.itemId, reason: String(error) })
          await deps.enqueueSystem(record.roomId, { type: 'system-post', roomId: record.roomId, text: `worker 已结束，但工单事件写入失败（${String(error)}）；请手动 @ 成员继续` })
        }
      }
    },

    async progress(dispatchId, step) {
      requireRunning(dispatchId)
      let steps = buffered.get(dispatchId)
      if (steps === undefined) {
        steps = []
        buffered.set(dispatchId, steps)
      }
      steps.push(step)
      scheduleFlush(dispatchId)
    },

    openWorkOf(itemId) {
      const workers: Array<OpenWork['workers'][number]> = table.list()
        .filter(record => record.itemId === itemId && (record.state === 'running' || record.state === 'unknown'))
        .map(record => ({ dispatchId: record.id, state: record.state === 'running' ? 'working' : 'unknown' }))
      for (const [dispatchId, pending] of pendingItems) {
        if (pending === itemId && !table.has(dispatchId)) workers.push({ dispatchId, state: 'working' })
      }
      return { workers }
    },

    async cancel(dispatchId, reason) {
      await cancelDispatch(dispatchId, reason ?? '', 'cancelled')
    },

    async cancelRoom(roomId, reason = 'room removed') {
      await cancelRunning((record) => record.roomId === roomId, reason)
      // #4: deleting the room closes every lineage in it (the records stay until purgeOrphans / restart). A history clear
      // keeps the records, so its worktrees stay available to follow-ups.
      if (reason !== 'history cleared') {
        const byPath = new Map<string, string>()
        for (const record of table.list()) if (record.roomId === roomId && !byPath.has(record.worktreePath)) byPath.set(record.worktreePath, record.id)
        for (const [path, dispatchId] of byPath) await cleanupWorktree(path, { dispatchId })
      }
    },

    async cancelBot(botId) {
      await cancelRunning((record) => record.botId === botId, 'bot removed')
      // #4: the bot is gone, so all its lineages are closed whether they were running or already settled.
      const byPath = new Map<string, string>()
      for (const record of table.list()) if (record.botId === botId && !byPath.has(record.worktreePath)) byPath.set(record.worktreePath, record.id)
      for (const [path, dispatchId] of byPath) await cleanupWorktree(path, { dispatchId })
    },

    async purgeOrphans(roomIds) {
      let purged = 0
      for (const record of table.list()) {
        if (roomIds.has(record.roomId)) continue
        // The worker, its budget and its cards go before the record: a sink callback that lands after
        // this reads no record and is a no-op (`settleWithoutReport` / `flush`).
        const session = workers.get(record.id)
        releaseWorker(record.id)
        await cancelApprovalsOf(record.id, undefined)
        const timer = timers.get(record.id)
        if (timer !== undefined) clearTimeout(timer)
        timers.delete(record.id)
        buffered.delete(record.id)
        if (session !== undefined) await session.cancel('room removed').catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId: record.id, reason: String(error) }) })
        await withStorageRetry(() => table.delete(record.id), retry)
        // #4: the record is the commit point — once it is gone the lineage is closed; the shared worktree goes once (deduped).
        await cleanupWorktree(record.worktreePath, { dispatchId: record.id })
        purged += 1
        log('dispatch.purged', { dispatchId: record.id, roomId: record.roomId, state: record.state })
      }
      return purged
    },

    async recover() {
      // F14: a `running` record whose worker did not survive the restart is `unknown`, never silently `failed`.
      for (const record of table.list()) {
        if (record.state !== 'running' || workers.has(record.id)) continue
        await withStorageRetry(() => table.update(record.id, (current) => ({ ...current, state: 'unknown', settledAt: now(), reason: 'host restarted' })), retry)
        await settleCard(record, 'unknown')
        // Design 009 WF6: the bot that waited on this worker hears it from here (rooms recovered first, so the executor answers).
        await notifyReceipt(record, 'unknown')
        await closeLineageIfComplete(record.id)
      }
      // #4 startup retry: a closed lineage whose directory outlived a crash between settlement and cleanup (or a failed
      // removal) gives it back now; a directory already gone takes `remove`'s `prune` fallback.
      for (const record of table.list()) {
        if (record.state === 'running') continue
        const round = roundOf((id) => table.get(id), record.id)
        if (round === undefined || round < followUpRoundsMax) continue
        await cleanupWorktree(record.worktreePath, { dispatchId: record.id })
      }
    },

    async resolveApproval(callId, outcome) {
      const entry = approvals.get(callId)
      // Already answered by the settlement (cancel, F12, a report): the command only lands the card patch now.
      if (entry === undefined) return
      approvals.delete(callId)
      entry.resolve(outcome)
    },

    async dispose() {
      for (const [dispatchId, session] of [...workers]) {
        releaseWorker(dispatchId)
        // No executor is left to run a card patch on unload; the adapter is answered all the same.
        await cancelApprovalsOf(dispatchId, undefined)
        await session.cancel('plugin disposed').catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId, reason: String(error) }) })
      }
      for (const [dispatchId, timer] of timers) {
        clearTimeout(timer)
        await flush(dispatchId).catch(() => undefined)
      }
      timers.clear()
    },
  }
  return module
}
