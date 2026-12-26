/**
 * host/turns (design 2.2, 3.4 `TurnsFacade`, I2, I3, I17, I19, I20; 4.1 scheduler; A5 F1–F5, F9,
 * F17, F18): table `turns`, the per-bot slot, the global pending counter, the per-bot FIFOs and the
 * approval resolvers. The scheduler delivers a reserved turn through `BotBackend` and reports the
 * outcome to the room executor through `enqueueSystem(turn-finished)`; the executor settles the turn
 * (terminal write, F9 resolver sweep, slot release) and appends the reply post. Nothing here is
 * awaited from inside an executor except the plain Facade methods. Design 011: a busy trunk's next
 * trigger becomes a fork line (`pump` decides through `lines.ts`, `fork.ts` delivers it).
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { ApprovalOutcome } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import {
  buildTurnBody, catchUpLines, cutTailAtCodeUnits, fitCatchUp, operationIdFor, receiptSinceThenOf,
  type ItemStatus, type Post, type RoomMessage, type Turn, type TurnBodyInput, type TurnState, type TurnTrigger,
} from '../../shared/domain/index.ts'
import { causeOf } from '../backends/process.ts'
import type { BotsFacade, ReserveOptions, TurnsFacade, TurnSettlement } from '../facade.ts'
import { newId } from '../ids.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BackendStatus, type BotBackend, type BotBackendInput, type GitWorktree, type HistoryReader, type QuestionOutcome, type TurnActivityEvent, type TurnInput,
} from '../ports.ts'
import { toTurn, turnKey, type DispatchRecord, type Storage, type TurnRecord } from '../storage/index.ts'
import { withStorageRetry, type Sleeper, type RetryOptions } from '../storage/retry.ts'
import { createActivityRing, type ActivityRing } from './activity.ts'
import { createForkLines, type LineRef } from './fork.ts'
import { lineDecisionOf, queuedReasonOf } from './lines.ts'
import { createSessionWorktrees, type CwdPlan, type SessionEntry } from './worktree.ts'

export interface MailInfo {
  readonly type: 'handoff' | 'handoff_result'
  readonly fromBotId: string
  readonly toBotId: string
  readonly srcTurnOpId: string
  readonly reason: string | undefined
  /** #31: the names as committed (`handoff.infoOf`); absent on rows from before the field. */
  readonly fromName: string | undefined
  readonly toName: string | undefined
}

export interface WakeInfo {
  readonly itemTitle: string
  readonly itemStatus: ItemStatus
  readonly note: string
  /** The item's id, named in the turn body (a CLI bot has no way to look a title up). */
  readonly itemId?: string | undefined
}

export interface TurnsDeps {
  readonly storage: Pick<Storage, 'turns'>
  readonly bots: Pick<BotsFacade, 'get'>
  /** Member ids of the room, undefined when the room is missing (I20). */
  readonly roomMembers: (roomId: string) => readonly string[] | undefined
  readonly roomName: (roomId: string) => string
  readonly roomDefaultWorkingDir: (roomId: string) => string | undefined
  /** Design 004 F13: the room's clear point (`seq` only); undefined when the room was never cleared or is gone. */
  readonly roomClearPoint: (roomId: string) => { readonly seq: number } | undefined
  readonly history: HistoryReader
  readonly postOf: (postId: string) => Post | undefined
  readonly mailOf: (mailId: string) => MailInfo | undefined
  readonly wakeOf: (eventId: string) => WakeInfo | undefined
  /** Design 009 DW2: the dispatch record a `worker_failed` turn reads its body from at delivery (settled records are immutable). */
  readonly dispatchOf: (dispatchId: string) => DispatchRecord | undefined
  /** The adapter for the bot's `AgentRef`; undefined = no backend for that kind. */
  readonly backendFor: (bot: BotBackendInput['bot']) => BotBackend | undefined
  /** `rooms.enqueue(cmd, 'system')`; never awaited from inside an executor (I18). */
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  /** Design 003: a session closed for good (`forgetSession` / `forgetRoom`) leaves the bot's `backends` row through this; absent → the startup sweep removes it. */
  readonly onSessionClosed?: ((botId: string, roomId: string) => Promise<void>) | undefined
  /** F2 budget override (tests); default `LIMITS.turnRunMaxMs`. */
  readonly turnRunMaxMs?: number | undefined
  /** Design 008 K2: the absolute ceiling of one delivery (the plugin config `turns.maxWallMs`); default `LIMITS.turnWallMaxMs`. Any value is taken; the timers are clamped to `MAX_TIMER_MS` and recompute on fire. */
  readonly turnWallMaxMs?: number | undefined
  /** Design 003 R0: sessions open at once, plugin-wide (the plugin config `sessions.maxOpen`); default `LIMITS.sessionsOpenMax`, 0 = no limit. */
  readonly maxOpenSessions?: number | undefined
  /**
   * Design 011 F2: fork lines a busy (bot, room) may run next to its trunk (the plugin config `turns.maxForks`);
   * default `LIMITS.turnForksMax`, `0` = never fork = the queueing of before the design. Read by `pump`'s line
   * decision and by the board's `queuedReason`.
   */
  readonly maxForks?: number | undefined
  /**
   * The hand-off chain depth cap a receipt body reads (`depthCapped` and the number its prose names); the plugin
   * config `handoffs.depthMax`, the same value `host/handoff` `plan` caps by; default `LIMITS.handoffDepthMax`.
   */
  readonly handoffDepthMax?: number | undefined
  /** Design 011 F3 / N7: the adapter a session's worktree is created through; absent → every session runs on the room directory, as before the design. */
  readonly worktree?: GitWorktree | undefined
  /** Design 011 §4.3: the (bot, room)'s row entry (`{ roomId, sessionId, worktreePath? }`), read at every session creation. */
  readonly sessionEntryOf?: ((botId: string, roomId: string) => SessionEntry | undefined) | undefined
  /** Design 011 §4.4: every entry of the bot's row — `forgetBot` removes their worktrees by row, cached or evicted (N7: an evicted session keeps id and worktree). */
  readonly sessionEntriesOf?: ((botId: string) => readonly SessionEntry[]) | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: Sleeper | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface SettleOptions {
  /**
   * Count this settlement as one attempt (F3 / F4): a turn whose backend never opened never reached
   * `markDelivered`, yet F1's `attempts < 3` must still bound human retries of it.
   */
  readonly countAttempt?: boolean
  /**
   * Write only if the record is still `reserved` when the write runs (#27): a human cancel that read `reserved`
   * races `markDelivered`'s write; settling a turn that became `delivered` in between would leave its delivery
   * running with a terminal record — no abort, no `turn-finished`. Returns false when nothing was written.
   */
  readonly onlyReserved?: boolean
}

export interface TurnsModule extends TurnsFacade {
  /** Step 1.5 catch-up snapshot for one bot of a room (I4 / I11); throws HistoryUnreadable. */
  snapshotOf(roomId: string, botId: string): string
  recordOf(operationId: string): TurnRecord | undefined
  /**
   * Design 004 F13 / #2: the seq of the post a turn was triggered through (the guard's own anchor — a hand-off's
   * source post, the original turn's trigger post for a receipt turn), or `undefined` for an unknown turn and a
   * trigger without a post (a wake, a card-less dispatch). Read by `host/api/dto.ts` for the notice's `triggerSeq`.
   */
  triggerSeqOf(operationId: string): number | undefined
  pendingCount(): number
  /** operationId of the bot's delivered turn in the room, if any (BotLight / I2, per (bot, room) — design 003 N3). */
  slotOf(botId: string, roomId: string): string | undefined
  /** Whether the bot has a queued or running turn — in that room, or in any room when no room is given (a backend idle dispose checks this first, design 4.3). */
  hasPending(botId: string, roomId?: string | undefined): boolean
  /**
   * 5.3 startup: rebuild the pending count, settle `reserved` turns that used up their attempts
   * (F17), replay the other `reserved` ones ≤ `replayConcurrencyMax` at a time, settle `delivered`
   * through `probeReply` (F18).
   */
  recover(): Promise<void>
  dispose(): Promise<void>
  /** A turn that never reached `delivered` gives its global reservation back here — the one settlement entry (I17). False: nothing was written (`onlyReserved`). */
  settle(operationId: string, settlement: TurnSettlement, opts?: SettleOptions): Promise<boolean>
  /**
   * Design 002 R3: every live turn of the room ends `cancelled` here, delivered ones too (the room's
   * `turn-finished` is dropped by the gate once the room row is gone, so this module settles itself).
   * Terminal turns are left alone. The reason names the cause (design 004 K3: `'history cleared'` for
   * a history clear, the default for a removed room); it is the turns' `error` and the 「已取消」 notice's.
   */
  cancelRoom(roomId: string, reason?: string): Promise<void>
  /** Design 002 B3: the same for every live turn of the bot; the rooms still exist, so their executors land the 「已取消」 notice. */
  cancelBot(botId: string): Promise<void>
  /**
   * Design 002 startup step 0: deletes every turn whose `roomId` is not in the set and releases its
   * in-memory state (reservation, slot, timer, cards). Records of the set's rooms are not touched.
   * Returns the number of records deleted. Only `has` is read, and at the moment a record is judged:
   * the sweep hands in a live view of the `rooms` table, so a room created while an earlier record
   * was being deleted is never taken for an orphan.
   */
  purgeOrphans(roomIds: Pick<ReadonlySet<string>, 'has'>): Promise<number>
  /**
   * Design 002 startup step 0, after `purgeOrphans`: a non-terminal turn of a bot outside the set (the
   * removal stopped between its commit point and `cancelBot`) ends `cancelled` here, without a pump and
   * without a post — `recover` would otherwise replay it into a room for a bot that no longer exists.
   * The record stays (D5). Returns the number of turns settled.
   */
  settleOrphanBots(botIds: Pick<ReadonlySet<string>, 'has'>): Promise<number>
  /**
   * Design 002 B3 / R4: the bot is gone — its cached session is cancelled and dropped, its queued
   * turns are settled (a dropped reservation would leak the global count, I17). Run after `cancelBot`.
   * An `open` still in flight for the bot is forgotten too (design 004 §4.2): the session it produces
   * is closed on arrival, never cached.
   */
  forgetBot(botId: string): Promise<void>
  /**
   * Design 003 N7: the bot's session of one room is closed and dropped (the bot left the room, or the
   * session cap chose it); a delivery still inside that session ends through the adapter. The stored
   * session id stays. Nothing held → a no-op. An `open` still in flight for the (bot, room) is
   * forgotten too (design 004 §4.2): the session it produces is closed on arrival, never cached.
   */
  forgetSession(botId: string, roomId: string): Promise<void>
  /** Design 003 R5: every session of the room, whatever bot holds it — run after `cancelRoom` when the room is removed. The in-flight opens of the room are forgotten too (design 004 §4.2). */
  forgetRoom(roomId: string): Promise<void>
  /**
   * S2: the human answered / dismissed a turn question card. Throws UnknownQuestion; calls the
   * resolver exactly once with the picks (or the denial) and resumes the turn timer.
   */
  resolveQuestion(callId: string, outcome: QuestionOutcome): Promise<void>
  /**
   * Design 004 F13: a turn that was triggered before the room's clear point is never retried — `retry`
   * refuses it, and so does the API's `handoff.retry` (which re-posts the turn's `handoff-eval`); a
   * `cancelled` turn is refused like a `failed` one. Throws `invalidRequest`; a trigger without a post
   * (a wake) or whose posts are gone is not refused.
   */
  refuseRetryBeforeClear(operationId: string): void
  /**
   * Design 009 K6: whether `retry` would refuse this turn for the clear-point reason (the judgement of
   * `refuseRetryBeforeClear`, without its throw). The failure post's notice asks it, so a turn whose trigger sits under
   * the clear point gets no 「重试」 button the client's own post-seq gate would still show.
   */
  retryRefused(operationId: string): boolean
}

interface Runtime {
  readonly controller: AbortController
  readonly deliveredAt: number
  /** Design 008 K1: the last activity signal, initially `deliveredAt`; the idle deadline is this + `turnRunMaxMs`, reset to now when a pause ends (N2). */
  lastActivityAt: number
  pausedMs: number
  pausedSince: number | undefined
  timer: ReturnType<typeof setTimeout> | undefined
}

/**
 * Design 008 K5: a turn's activity ring, created on its turn's first signal (F1) and keyed by operationId —
 * not on `Runtime`, which is deleted when the delivery returns while the ring outlives it for the summary.
 * `flushTimer` / `pushedAt` belong to the push throttle (K7); the ring is frozen at settlement (N5) and
 * evicted by the per-session LRU (N7).
 */
interface ActivityEntry {
  readonly botId: string
  readonly roomId: string
  readonly ring: ActivityRing
  flushTimer: ReturnType<typeof setTimeout> | undefined
  /** Host clock of the last board push; 0 = none yet, so the first line goes out at once. */
  pushedAt: number
}

interface ResolverEntry {
  readonly resolve: (outcome: ApprovalOutcome) => void
  readonly turnOpId: string
  /** Handed to a repeated request for the same tool call, so a duplicate never strands the first asker (I19). */
  readonly promise: Promise<ApprovalOutcome>
}

/** S2: the question twin of `ResolverEntry` — one entry per turn question card. */
interface QuestionResolverEntry {
  readonly resolve: (outcome: QuestionOutcome) => void
  readonly turnOpId: string
  readonly promise: Promise<QuestionOutcome>
}

/** What an unfinished turn leaves its open questions with (F9 / I19 for questions): the agent is told, never left waiting. */
const QUESTION_TURN_ENDED: QuestionOutcome = { kind: 'denied', message: 'the turn ended before the question was answered' }

const TERMINAL: readonly TurnState[] = ['done', 'failed', 'cancelled', 'unknown']

/**
 * The longest delay Node arms a timer with: above 2^31 − 1 ms it warns and fires at once, so a ceiling of
 * "effectively none" (a `turnWallMaxMs` ≥ 24.8 days) would turn the re-arm into a millisecond spin. Both timer
 * sites recompute from the clock when they fire, so the real deadline survives the clamp; `Config.turns.maxWallMs`
 * is bounded by the same number.
 */
export const MAX_TIMER_MS = 2 ** 31 - 1

export function createTurns(deps: TurnsDeps): TurnsModule {
  const table = deps.storage.turns
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) }))
  const retry: RetryOptions = { sleep: deps.sleep }
  const log = deps.log ?? (() => undefined)
  const turnRunMaxMs = deps.turnRunMaxMs ?? LIMITS.turnRunMaxMs
  const turnWallMaxMs = deps.turnWallMaxMs ?? LIMITS.turnWallMaxMs

  let pending = 0
  let disposed = false
  /**
   * Design 003 N2 / N3: a slot, a FIFO and a session belong to one bot in one room. The key is the
   * pair joined with a separator no id contains, so a bot's entries are found by prefix.
   */
  const keyOf = (botId: string, roomId: string): string => `${botId}\u0000${roomId}`
  const BOT_PREFIX = (botId: string): string => `${botId}\u0000`
  const slots = new Map<string, string>()
  const fifo = new Map<string, Turn[]>()
  const resolvers = new Map<string, ResolverEntry>()
  const questions = new Map<string, QuestionResolverEntry>()
  const listeners = new Set<(turnOpId: string, state: TurnState) => void>()
  interface CachedSession {
    readonly session: BackendSession
    readonly botId: string
    readonly roomId: string
    /** The cwd the session was opened on (design 003 F3): a room directory edited since reopens it. */
    readonly cwd: string | undefined
    /** When a turn last reused it: the least recently used idle session is what the cap closes first (design 003 R0). */
    lastUsedAt: number
  }
  const sessions = new Map<string, CachedSession>()
  /** The `open` in flight per (bot, room) (see `openSession`): a second turn there waits for it instead of starting another process. */
  const opening = new Map<string, Promise<BackendSession | undefined>>()
  /**
   * Design 004 §4.2 (K4): the forget generation per (bot, room). `forgetSession` / `forgetRoom` add one;
   * an open that started under an earlier generation is a late open — its session is closed on arrival.
   * A count rather than a flag: there is never a mark left behind that nobody consumes.
   */
  const forgotten = new Map<string, number>()
  const forgetGeneration = (key: string): number => forgotten.get(key) ?? 0
  const forget = (key: string): void => { forgotten.set(key, forgetGeneration(key) + 1) }
  /** Design 003 R0: how many sessions may be open at once; 0 = no limit. */
  const maxOpen = deps.maxOpenSessions ?? LIMITS.sessionsOpenMax
  /** Turns waiting for a session slot while every open session is busy; one is woken per release. */
  const capacityWaiters: Array<() => void> = []
  const runtime = new Map<string, Runtime>()
  /**
   * Cancels (#27) that found the record `delivered` but no runtime entry: the pump is between `markDelivered` and
   * `deliverThrough`'s registration, so there is no controller to abort yet. The id → reason waits here and
   * `deliverThrough` aborts with it right after it registers — without this the cancel was a silent no-op and the
   * adapter ran on. `retry` forgets it (a fresh attempt inherits no abort) and `dispose` drops the map.
   */
  const pendingCancels = new Map<string, string>()
  /** Abort the live delivery now, or as soon as it registers; the caller settles what must not wait for the executor. */
  const abortOrDefer = (operationId: string, reason: string): void => {
    const state = runtime.get(operationId)
    if (state !== undefined) { state.controller.abort(reason); return }
    pendingCancels.set(operationId, reason)
  }
  /** Design 008 K5: the activity rings by operationId — host memory only (N3); `arm` reads `openCount` here. */
  const activity = new Map<string, ActivityEntry>()
  /** Design 008 N7 / §4.1 ⑧: each session key's rings in creation order (oldest first, the running one included). */
  const historyOf = new Map<string, string[]>()
  /** F17 startup replay: at most `replayConcurrencyMax` replayed turns are in flight at once. */
  let replayQueue: Turn[] = []
  const replaying = new Set<string>()
  /** Design 011 F2: fork lines per busy (bot, room); 0 = never fork (L4). */
  const maxForks = deps.maxForks ?? LIMITS.turnForksMax
  const handoffDepthMax = deps.handoffDepthMax ?? LIMITS.handoffDepthMax
  /**
   * Design 011 N3: the line a turn was claimed on, for the board's 「分叉 n」 badge — host memory only, the record
   * never has it (§10-1). Written at the pump's claim (trunk → delete, fork → set); freed with the 008 ring.
   */
  const lineOf = new Map<string, number>()
  /** Design 011 N11: turns whose fork open was refused retryably — never forked again (the head would hot-loop). */
  const forkRefused = new Set<string>()
  /** Design 011 L2: keys whose backend refused a fork for good (unsupported); no fork attempt until the session is replaced. */
  const forkless = new Map<string, string>()

  const recordOf = (operationId: string): TurnRecord | undefined => table.get(turnKey(operationId))
  const notify = (operationId: string, state: TurnState): void => {
    for (const listener of [...listeners]) {
      try {
        listener(operationId, state)
      } catch (error) {
        console.error(`bot-rooms.turns: listener failed for ${operationId}: ${String(error)}`)
      }
    }
  }
  /** Design 011 §4.1: a queued turn's `queuedReason` is derived when its entry is built, so a change of line state re-pushes it. */
  const notifyQueued = (key: string): void => {
    for (const turn of fifo.get(key) ?? []) if (recordOf(turn.operationId)?.state === 'reserved') notify(turn.operationId, 'reserved')
  }
  const releasePending = (count: number): void => {
    pending = Math.max(0, pending - count)
  }
  const botName = (botId: string): string => deps.bots.get(botId)?.name ?? botId
  /** #31: a name recorded on the mail outranks the bots table; no mail → the caller's fallback. */
  const mailName = (recorded: string | undefined, botId: string | undefined, fallback: string): string =>
    recorded ?? (botId === undefined ? fallback : botName(botId))

  /* ------------------------------------------------------------------ snapshots / bodies */

  function snapshotOf(roomId: string, botId: string): string {
    let messages: readonly RoomMessage[]
    try {
      messages = deps.history.recent(roomId, LIMITS.catchUpWindow)
      return fitCatchUp(catchUpLines({ messages, completed: deps.history.completed(roomId, messages), botId }))
    } catch (error) {
      throw new BotRoomsError('HistoryUnreadable', `${roomId}/${botId}: ${String(error)}`)
    }
  }

  function messageOf(post: Post): RoomMessage {
    const turns = table.list()
      .filter((record) => record.roomId === post.roomId && record.trigger.kind === 'post' && record.trigger.postId === post.id)
      .map((record) => ({ operationId: record.operationId, botId: record.botId, botName: botName(record.botId), error: record.state === 'failed' }))
    return { id: post.id, roomId: post.roomId, seq: post.seq, author: post.author, text: post.text, createdAt: post.createdAt, turns, replyTo: post.replyTo }
  }

  /** The reply a post quotes, for the turn body: the stored post's whole text, or its excerpt if that post is gone. */
  function quotedOf(post: Post): NonNullable<TurnBodyInput['quoted']> | undefined {
    const ref = post.replyTo
    if (ref === undefined) return undefined
    return { postId: ref.postId, authorName: ref.name, text: deps.postOf(ref.postId)?.text || ref.excerpt }
  }

  function input(turn: Turn): TurnInput {
    const roomName = deps.roomName(turn.roomId)
    const name = botName(turn.botId)
    const catchUp = turn.context ?? ''
    // The roster the room rules list: every other member's full name (a removed member or room reads as none).
    const members = (deps.roomMembers(turn.roomId) ?? []).filter((memberId) => memberId !== turn.botId).map(botName)
    // 分歧七: a delivery on a fork line opens with the fork preamble. At delivery time `lineOf` names exactly the fork
    // deliveries (the pump writes it at the claim and deletes it when the same turn takes the trunk).
    const fork = lineOf.has(turn.operationId)
    switch (turn.trigger.kind) {
      case 'post': {
        const post = deps.postOf(turn.trigger.postId)
        if (post === undefined) throw new BotRoomsError('InternalError', `post ${turn.trigger.postId} of turn ${turn.operationId} is gone`)
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body: buildTurnBody({ roomName, botName: name, original: messageOf(post), catchUp, quoted: quotedOf(post), members, fork }) }
      }
      case 'handoff': {
        const post = deps.postOf(turn.trigger.fromPostId)
        if (post === undefined) throw new BotRoomsError('InternalError', `post ${turn.trigger.fromPostId} of turn ${turn.operationId} is gone`)
        const mail = deps.mailOf(turn.trigger.mailId)
        const body = buildTurnBody({
          roomName, botName: name, original: messageOf(post), catchUp, members, fork,
          handoff: { requesterName: mailName(mail?.fromName, mail?.fromBotId, name), handoffId: turn.trigger.mailId },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
      case 'handoff_result': {
        const mail = deps.mailOf(turn.trigger.mailId)
        const original: RoomMessage = { id: turn.trigger.mailId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp: '', members, fork,
          handoffRejected: { fromName: mailName(mail?.fromName, mail?.fromBotId, name), reason: mail?.reason },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp: '', body }
      }
      case 'wake': {
        const wake = deps.wakeOf(turn.trigger.eventId)
        const original: RoomMessage = { id: turn.trigger.eventId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: wake?.note ?? '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp, members, fork,
          wake: wake ?? { itemTitle: turn.trigger.eventId, itemStatus: 'working', note: '' },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
      case 'handoff_failed': {
        // Design 009 §4.1 ⑤ / F21: the facts live in the trigger; the mail, the target's record and its ring only refine the body, so none of them may throw when gone.
        const targetId = targetTurnIdOf(turn.trigger)
        const mail = deps.mailOf(turn.trigger.mailId)
        const sinceThen = receiptSinceThenOf(turn.trigger, recordOf(targetId))
        const original: RoomMessage = { id: turn.trigger.mailId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp, members, fork,
          handoffFailed: {
            // #31: the mail's recorded name first — the target's row may be gone by the time the asker reads this.
            targetName: mailName(mail?.toName, mail?.toBotId, turn.trigger.targetName),
            outcome: turn.trigger.outcome,
            error: turn.trigger.error,
            // N4: once the target was retried its ring belongs to the retry, so the failed attempt's steps are not quoted.
            lastSteps: sinceThen === undefined ? (module.activityOf(targetId)?.steps ?? []).map((step) => step.text) : [],
            ...(sinceThen === undefined ? {} : { sinceThen }),
            // `DECISIONS.md` O: the cap is the configured one, so a room at 32 does not read 「depth limit (3)」 at depth 3.
            depthCapped: turn.depth >= handoffDepthMax, depthLimit: handoffDepthMax,
          },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
      case 'worker_failed': {
        // Design 009 §4.2 ③ / WF21: the record and the card are read back at delivery (a settled dispatch is immutable); a missing one degrades the body, never throws.
        const record = deps.dispatchOf(turn.trigger.dispatchId)
        const card = turn.trigger.cardPostId === undefined ? undefined : deps.postOf(turn.trigger.cardPostId)?.card
        const original: RoomMessage = { id: turn.trigger.dispatchId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp, members, fork,
          workerFailed: {
            dispatchId: turn.trigger.dispatchId,
            task: record?.task ?? '(record gone)',
            outcome: turn.trigger.outcome,
            reason: record?.reason ?? 'unknown failure',
            ...(record?.branch === undefined ? {} : { branch: record.branch }),
            ...(record?.worktreePath === undefined ? {} : { worktreePath: record.worktreePath }),
            ...(record?.itemId === undefined ? {} : { itemId: record.itemId }),
            lastSteps: card?.type === 'worker' ? (card.steps ?? []).map((step) => step.text) : [],
          },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
    }
  }

  /** The hand-off target's own turn (its record is read for the receipt's depth, seq anchor and `sinceThen`); the id scheme is `host/handoff`'s. */
  const targetTurnIdOf = (trigger: { readonly mailId: string }): string => `turn:mail:${trigger.mailId}`

  /**
   * The depth of a turn nobody passed one for (`ReserveOptions.depth`). Only right once the trigger's mail is committed:
   * `handoffEval` reserves its targets before `commit` writes the mails, so a `handoff` turn read 0 + 1 at every hop
   * until `DECISIONS.md` O-1 — the hand-off callers pass the depth now; this stays the fallback (post / wake / worker
   * receipts are depth 0; a mail already in the table is read as before). Replays never come here: a stored depth is kept.
   */
  function turnDepth(trigger: TurnTrigger): number {
    switch (trigger.kind) {
      case 'handoff':
      case 'handoff_failed': {
        // Design 009 K4 / N3: a receipt continues the chain — the asker's turn depth + 1, capped by `handoffTargets` as before.
        const mail = deps.mailOf(trigger.mailId)
        const source = mail === undefined ? undefined : recordOf(mail.srcTurnOpId)
        return (source?.depth ?? 0) + 1
      }
      case 'handoff_result': {
        const mail = deps.mailOf(trigger.mailId)
        const source = mail === undefined ? undefined : recordOf(mail.srcTurnOpId)
        return source?.depth ?? 0
      }
      default:
        // post / wake / worker_failed: nobody @-ed the bot (N8 — a worker receipt is the bot's own turn).
        return 0
    }
  }

  /**
   * Design 004 F13: the seq of the post a turn was triggered through — the post itself, the reply a hand-off
   * was requested from (`fromPostId`), or the original turn of a `handoff_result` mail. Design 009 N6: a
   * hand-off receipt hangs on its target's trigger post, a worker receipt on the worker card. Undefined for a
   * wake (no post) and when the post or the source turn is gone: nothing names a cleared line then.
   */
  function triggerSeqOf(trigger: TurnTrigger): number | undefined {
    switch (trigger.kind) {
      case 'post':
        return deps.postOf(trigger.postId)?.seq
      case 'handoff':
        return deps.postOf(trigger.fromPostId)?.seq
      case 'handoff_result': {
        const mail = deps.mailOf(trigger.mailId)
        const source = mail === undefined ? undefined : recordOf(mail.srcTurnOpId)
        return source === undefined ? undefined : triggerSeqOf(source.trigger)
      }
      case 'handoff_failed': {
        const target = recordOf(targetTurnIdOf(trigger))
        return target === undefined ? undefined : triggerSeqOf(target.trigger)
      }
      case 'worker_failed':
        return trigger.cardPostId === undefined ? undefined : deps.postOf(trigger.cardPostId)?.seq
      default:
        return undefined
    }
  }

  /** Design 004 F13 / 009 K11: whether the post a trigger came through sits at or under the room's clear point; an unknown seq never does (a wake, a card-less dispatch). */
  function underClearPoint(roomId: string, trigger: TurnTrigger): boolean {
    const clearPoint = deps.roomClearPoint(roomId)
    const seq = triggerSeqOf(trigger)
    return clearPoint !== undefined && seq !== undefined && seq <= clearPoint.seq
  }

  /** Design 004 F13: judged on the room's current clear point, so a second clear moves the line for the same turn. */
  function refuseRetryBeforeClear(operationId: string): void {
    const record = recordOf(operationId)
    if (record === undefined) return
    if (underClearPoint(record.roomId, record.trigger)) {
      throw new BotRoomsError('invalidRequest', `${operationId} was triggered before the room history was cleared`)
    }
  }

  /* ------------------------------------------------------------------ running time (F2 / C11, design 008 K1 / K2) */

  /** The two deadlines of a delivery, both per attempt (never `record.runningMs`): the idle one is void while a tool is open (N1b), the wall ceiling never is. */
  function deadlinesOf(operationId: string, state: Runtime): { readonly remaining: number; readonly idleLeft: number; readonly wallLeft: number } {
    const at = now()
    const elapsed = at - state.deliveredAt - state.pausedMs - (state.pausedSince === undefined ? 0 : at - state.pausedSince)
    const open = activity.get(operationId)?.ring.openCount() ?? 0
    const idleLeft = open > 0 ? Infinity : turnRunMaxMs - (at - state.lastActivityAt)
    const wallLeft = turnWallMaxMs - elapsed
    return { remaining: Math.max(0, Math.min(idleLeft, wallLeft)), idleLeft, wallLeft }
  }

  /**
   * Arms the turn's timer for whichever deadline comes first. A signal never re-arms (thousands of heartbeats
   * would each pay a clear + set); the callback recomputes once instead — a signal moved the idle deadline on,
   * or an open tool made it infinite — so the number of recomputations equals the number of expiries.
   * The one re-arm from outside is `touch` when the last open tool closes (the timer may sit on the ceiling).
   */
  function arm(operationId: string, record: TurnRecord): void {
    const state = runtime.get(operationId)
    // A delivery whose turn already ended (`cancelRoom` / `cancelBot` settle before it returns) gets no new timer.
    if (state === undefined || TERMINAL.includes(record.state)) return
    if (state.timer !== undefined) clearTimeout(state.timer)
    state.timer = undefined
    // An aborted delivery is ending on its own (the adapter is still draining frames): a timer here could only
    // abort again and log a second `turn.timeout` whose cause contradicts the settlement that the first abort fixed.
    if (state.controller.signal.aborted) return
    const { remaining, idleLeft, wallLeft } = deadlinesOf(operationId, state)
    // F7: a resume after the ceiling passed (or a budget of 0) ends the delivery at once, without a timer.
    if (remaining <= 0) {
      expire(operationId, record, idleLeft, wallLeft)
      return
    }
    state.timer = setTimeout(() => {
      state.timer = undefined
      const current = recordOf(operationId)
      if (current === undefined || TERMINAL.includes(current.state)) return
      arm(operationId, current)
    }, Math.min(remaining, MAX_TIMER_MS))
    state.timer.unref?.()
  }

  function expire(operationId: string, record: TurnRecord, idleLeft: number, wallLeft: number): void {
    const state = runtime.get(operationId)
    if (state === undefined) return
    // K12: the abort reason tells the two deadlines apart — `'timeout'` is the idle budget (today's reason), `'ceiling'` the wall limit.
    const cause = wallLeft <= idleLeft ? 'ceiling' : 'idle'
    log('turn.timeout', { operationId, botId: record.botId, roomId: record.roomId, cause })
    state.controller.abort(cause === 'idle' ? 'timeout' : 'ceiling')
  }

  /** Whether the turn still waits on a card (an approval or a question) — the pause goes on until the last one is answered. */
  const hasPendingCard = (operationId: string): boolean => {
    for (const entry of resolvers.values()) if (entry.turnOpId === operationId) return true
    for (const entry of questions.values()) if (entry.turnOpId === operationId) return true
    return false
  }

  function pauseTimer(operationId: string): void {
    const state = runtime.get(operationId)
    if (state === undefined || state.pausedSince !== undefined) return
    if (state.timer !== undefined) clearTimeout(state.timer)
    state.timer = undefined
    state.pausedSince = now()
  }

  function resumeTimer(operationId: string): void {
    const state = runtime.get(operationId)
    if (state === undefined) return
    // N2 / F6: a second card of the same turn keeps the pause its first card began — answering one of two must
    // not arm an idle timer while the agent is still blocked on the other.
    if (hasPendingCard(operationId)) return
    if (state.pausedSince !== undefined) {
      state.pausedMs += now() - state.pausedSince
      state.pausedSince = undefined
      // N2 / F6: waiting for the human is not silence — the signals that came during the pause do not shorten the window.
      state.lastActivityAt = now()
    }
    const record = recordOf(operationId)
    if (record !== undefined) arm(operationId, record)
  }

  /**
   * Design 008 §4.1 ②: one activity signal — the ring is created lazily (a backend that never signals has none,
   * F1), the idle clock moves, tool events feed the ring. Only the close of the last open tool re-arms.
   */
  function touch(operationId: string, record: TurnRecord, state: Runtime, event: TurnActivityEvent): void {
    const at = now()
    let entry = activity.get(operationId)
    if (entry === undefined) {
      entry = { botId: record.botId, roomId: record.roomId, ring: createActivityRing(state.deliveredAt, LIMITS.turnActivityStepsMax, LIMITS.turnActivityTextMax), flushTimer: undefined, pushedAt: 0 }
      activity.set(operationId, entry)
      admitRing(operationId, record)
    }
    state.lastActivityAt = at
    const openBefore = entry.ring.openCount()
    if (entry.ring.push(event, at)) schedulePush(operationId)
    // N1b: with the last tool closed the idle deadline applies again, so a timer parked on the ceiling must be
    // re-armed now. Never during a pause (F6): the timer is deliberately down until the human answers.
    if (state.pausedSince === undefined && openBefore > 0 && entry.ring.openCount() === 0) arm(operationId, record)
  }

  /* ------------------------------------------------------------------ activity ring lifecycle (design 008 §4.1 ⑤⑥⑧) */

  const clearFlushTimer = (entry: ActivityEntry): void => {
    if (entry.flushTimer !== undefined) clearTimeout(entry.flushTimer)
    entry.flushTimer = undefined
  }

  /** The ring and its pending push leave; so does its place in the session key's history. No push here. */
  function dropRing(operationId: string): void {
    const entry = activity.get(operationId)
    if (entry === undefined) return
    clearFlushTimer(entry)
    activity.delete(operationId)
    const key = keyOf(entry.botId, entry.roomId)
    const history = historyOf.get(key)
    if (history === undefined) return
    const at = history.indexOf(operationId)
    if (at >= 0) history.splice(at, 1)
    if (history.length === 0) historyOf.delete(key)
  }

  /**
   * N7 / §4.1 ⑧: a new ring joins the end of its session key's history; past the bound the oldest ring goes,
   * and its turn — when its record is still there — gets exactly one more board event, now without an
   * activity (the client drops the old summary; `flush` skips a record `purgeOrphans` deleted, F11b).
   */
  function admitRing(operationId: string, record: TurnRecord): void {
    const key = keyOf(record.botId, record.roomId)
    let history = historyOf.get(key)
    if (history === undefined) {
      history = []
      historyOf.set(key, history)
    }
    history.push(operationId)
    if (history.length <= LIMITS.turnActivityHistoryMax) return
    const oldest = history.shift()
    if (oldest === undefined) return
    dropRing(oldest)
    // Design 011 N3: the badge lives as long as the ring (E-5); the push below carries its absence.
    lineOf.delete(oldest)
    flush(oldest)
  }

  /**
   * K7: the first line goes out at once, then at most one push per `progressCoalesceMs`; the rest wait for the
   * remainder on one timer per turn. A push already waiting stands (the newest state goes out with it).
   */
  function schedulePush(operationId: string): void {
    const entry = activity.get(operationId)
    if (entry === undefined || entry.flushTimer !== undefined) return
    const wait = LIMITS.progressCoalesceMs - (now() - entry.pushedAt)
    if (wait <= 0) {
      flush(operationId)
      return
    }
    entry.flushTimer = setTimeout(() => { flush(operationId) }, wait)
    entry.flushTimer.unref?.()
  }

  function flush(operationId: string): void {
    const entry = activity.get(operationId)
    if (entry !== undefined) {
      clearFlushTimer(entry)
      entry.pushedAt = now()
    }
    const record = recordOf(operationId)
    // F11b: the record is gone (`purgeOrphans`) — a push would only mark the client dirty for a 400 refetch.
    if (record === undefined) return
    notify(operationId, record.state)
  }

  /**
   * N5: the ring freezes once (the ring keeps the first `ranMs`), its pending push goes with it (F11) — the
   * terminal event that follows the settlement carries the frozen ring itself. No ring, nothing to do (F1).
   */
  function freezeRing(operationId: string, ranMs: number | undefined, turnDone: boolean): void {
    const entry = activity.get(operationId)
    if (entry === undefined) return
    clearFlushTimer(entry)
    entry.ring.freeze(ranMs, turnDone)
  }

  const pausedMsOf = (state: Runtime, at: number): number => state.pausedMs + (state.pausedSince === undefined ? 0 : at - state.pausedSince)

  /* ------------------------------------------------------------------ backends */

  /**
   * The turn a sink request belongs to: the (bot, room) session's slot, else the request's own turn when it is one of this bot's.
   * A fork's sink (design 011 N6, `line`) owns its turn only: the trunk's slot is never asked, so an approval /
   * question / activity of a fork line opens a card on that fork and nothing else.
   */
  function ownerOf(botId: string, roomId: string, turnOpId: string, line?: LineRef): TurnRecord | undefined {
    if (line !== undefined) {
      const own = recordOf(line.turnOpId)
      return own === undefined || TERMINAL.includes(own.state) ? undefined : own
    }
    const owner = slots.get(keyOf(botId, roomId))
    const ownerRecord = owner === undefined ? undefined : recordOf(owner)
    const named = turnOpId.length > 0 ? recordOf(turnOpId) : undefined
    const target = ownerRecord ?? (named !== undefined && named.botId === botId ? named : undefined)
    // A turn that already ended is not a live owner: `cancelRoom` / `cancelBot` keep the slot until the
    // aborted delivery returns, and a request from that delivery must not open a card nobody answers.
    return target === undefined || TERMINAL.includes(target.state) ? undefined : target
  }

  function sinkFor(botId: string, roomId: string, line?: LineRef): BackendSink {
    return {
      onStatus: (state: BackendStatus) => {
        if (state.kind === 'error') log('backend.status', { botId, reason: state.reason })
      },
      onApproval: (request) => {
        const target = ownerOf(botId, roomId, request.turnOpId, line)
        // F8: no live turn owns the request → fail closed (`unavailable`), never a default allow.
        if (target === undefined) return Promise.resolve('unavailable' as const)
        // The card id is minted here (turn-scoped, so two agents that both say "call-1" never share a card);
        // the agent's tool call id only names the tool call inside it.
        const callId = request.callId.length > 0 ? `${target.operationId}#${request.callId}` : newId('call')
        const standing = resolvers.get(callId)
        // The same tool call of the same turn asking again waits on the first decision (I19: one card per call).
        if (standing !== undefined && standing.turnOpId === target.operationId) return standing.promise
        let decide: (outcome: ApprovalOutcome) => void = () => undefined
        const promise = new Promise<ApprovalOutcome>((resolve) => { decide = resolve })
        resolvers.set(callId, { resolve: decide, turnOpId: target.operationId, promise })
        pauseTimer(target.operationId)
        void deps.enqueueSystem(target.roomId, {
          type: 'approval-requested', roomId: target.roomId, callId, turnOpId: target.operationId, botId,
          request: { toolName: request.toolName, ...(request.reason === undefined ? {} : { reason: request.reason }) },
        }).catch((error: unknown) => {
          console.error(`bot-rooms.turns: approval-requested enqueue failed: ${String(error)}`)
          const entry = resolvers.get(callId)
          if (entry !== undefined) {
            resolvers.delete(callId)
            entry.resolve('unavailable')
          }
          // No card came out of the pause, so the turn's clock must run again (otherwise the rest of the turn has no timer).
          resumeTimer(target.operationId)
        })
        return promise
      },
      onQuestion: (request) => {
        // S2: the same ownership rule as an approval — the slot is the truth, the request's turnOpId only counts when it is this bot's.
        const target = ownerOf(botId, roomId, request.turnOpId, line)
        // Fail closed: no live turn owns the question → the agent is denied, never answered by a default.
        if (target === undefined) return Promise.resolve({ kind: 'denied', message: 'no live turn of this bot can take the question' } as const)
        const callId = request.callId.length > 0 ? `${target.operationId}#${request.callId}` : newId('ask')
        const standing = questions.get(callId)
        // The same tool call of the same turn asking again waits on the first card (one card per call).
        if (standing !== undefined && standing.turnOpId === target.operationId) return standing.promise
        let decide: (outcome: QuestionOutcome) => void = () => undefined
        const promise = new Promise<QuestionOutcome>((resolve) => { decide = resolve })
        questions.set(callId, { resolve: decide, turnOpId: target.operationId, promise })
        pauseTimer(target.operationId)
        void deps.enqueueSystem(target.roomId, {
          type: 'question-requested', roomId: target.roomId, callId, turnOpId: target.operationId, botId,
          title: request.title, questions: request.questions,
        }).catch((error: unknown) => {
          console.error(`bot-rooms.turns: question-requested enqueue failed: ${String(error)}`)
          const entry = questions.get(callId)
          if (entry !== undefined) {
            questions.delete(callId)
            entry.resolve({ kind: 'denied', message: 'the question card could not be written' })
          }
          // Same as an approval: the card never came out, so the pause ends here.
          resumeTimer(target.operationId)
        })
        return promise
      },
      onProgress: () => {
        // Turn sessions have no progress card in v1 (worker cards come from dispatch).
        return Promise.resolve()
      },
      onActivity: (event) => {
        // The port is synchronous and must never throw into the adapter (K4): a bug here is logged, not propagated.
        try {
          // The session's slot is the owner (a request names no turn); a turn that already ended owns nothing (F9).
          const target = ownerOf(botId, roomId, '', line)
          if (target === undefined) return
          const state = runtime.get(target.operationId)
          if (state === undefined) {
            // F10: `delivered` without a runtime is the normal window between the delivery's return and the executor's
            // settle — silent. `reserved` means the signal found a turn that was never delivered to: worth a log line.
            if (target.state === 'reserved') log('turn.activityOrphan', { operationId: target.operationId, botId, roomId, type: event.type })
            return
          }
          touch(target.operationId, target, state, event)
        } catch (error) {
          log('turn.activityFailed', { botId, roomId, type: event.type, reason: causeOf(error) })
        }
      },
    }
  }

  /** The cwd a (bot, room) session runs on (design 003 N1): the room's directory, else the bot's own first one. */
  const cwdOf = (bot: BotBackendInput['bot'], roomId: string): string | undefined => deps.roomDefaultWorkingDir(roomId) ?? bot.workingDirs[0]

  /**
   * Design 011 §4.3: the session worktree seam — which cwd the next session of a (bot, room) runs on, the prepared
   * worktrees whose id has not landed yet, and the directories that go with a replaced session. Built over the
   * closures below (`closeThrough` / `forgetStored` are function declarations, so they are hoisted).
   */
  const worktrees = createSessionWorktrees({
    worktree: deps.worktree,
    log,
    keyOf,
    baseOf: cwdOf,
    ...(deps.sessionEntryOf === undefined ? {} : { sessionEntryOf: deps.sessionEntryOf }),
    isMember: (botId, roomId) => deps.roomMembers(roomId)?.includes(botId) === true,
    forgetGeneration,
  })

  /**
   * Design 003 R0: makes one open slot. Past the cap the least recently used idle session — no turn of its
   * (bot, room) holds the slot — is closed (it resumes from its stored id next time); while every open
   * session is busy the open waits, and is woken by the next release (`freeSlot`, a closed session).
   */
  async function makeRoomForSession(key: string, operationId: string): Promise<boolean> {
    if (maxOpen <= 0) return true
    const waitStartedAt = now()
    for (;;) {
      if (disposed) return false
      // Judged before any eviction: a turn that ended while it waited (cancelled, room removed) takes nothing with it.
      if (recordOf(operationId)?.state !== 'reserved') return false
      // This open counts once: not yet registered on the first pass, in `opening` on the ones after an eviction.
      if (sessions.size + opening.size + (opening.has(key) ? 0 : 1) <= maxOpen) return true
      // Design 011 L10: a session whose trunk is idle but that still runs a fork is not idle either.
      const victim = [...sessions]
        .filter(([key]) => !slots.has(key) && forks.countOf(key) === 0)
        .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)[0]
      if (victim !== undefined) {
        const [key, cached] = victim
        sessions.delete(key)
        log('backend.sessionEvicted', { botId: cached.botId, roomId: cached.roomId, open: sessions.size })
        await closeThrough(cached, 'session cap')
        continue
      }
      // #8: the wait has its own bound. The turn timer only starts at delivery, so a turn waiting here relied on
      // the busy sessions ending; a delivery that never leaves its adapter would wait for ever. The bound is the
      // wall ceiling (design 008 K11): a busy session may legitimately hold its slot until then, however active;
      // the turn then fails like an open that could not get a session, and is retryable.
      const remaining = turnWallMaxMs - (now() - waitStartedAt)
      if (remaining <= 0) {
        log('backend.sessionWaitTimeout', { operationId, open: sessions.size, waitMs: turnWallMaxMs })
        throw new BackendOpenError('config', false, `no session slot freed within ${String(turnWallMaxMs)} ms (${String(sessions.size)} open, all busy)`)
      }
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer)
          // Woken by the timer: leave the queue, or the next release would be spent on this no-op (#8 review).
          const at = capacityWaiters.indexOf(wake)
          if (at >= 0) capacityWaiters.splice(at, 1)
          resolve()
        }
        const timer = setTimeout(wake, Math.min(remaining, MAX_TIMER_MS))
        capacityWaiters.push(wake)
      })
    }
  }

  /** One waiting open may proceed: a session closed, or a turn ended and its session became idle. */
  function releaseCapacity(): void {
    capacityWaiters.shift()?.()
  }

  /** A slot goes back with its owner check (design 002 D6); the cap's waiters hear of it (design 003 R0). */
  const freeSlot = (key: string, operationId: string): void => {
    if (slots.get(key) === operationId) slots.delete(key)
    releaseCapacity()
  }

  /**
   * The session of (bot, room) for the turn `operationId`. Undefined when the turn stopped being `reserved`
   * while it waited for a session slot (cancelled, its room removed) or the plugin was disposed: nothing is
   * opened for a turn that will not run, and the caller ends like a `markDelivered` that yielded.
   */
  async function openSession(bot: BotBackendInput['bot'], roomId: string, operationId: string): Promise<BackendSession | undefined> {
    const key = keyOf(bot.id, roomId)
    // Design 011 §4.3: the cwd of the next session — the room directory, or the session's worktree (one is prepared
    // below when the row has none and the directory is inside a repository).
    const plan = await worktrees.planOf(bot, roomId)
    const cached = sessions.get(key)
    // A `cwd` of `undefined` (a bot without any directory) is a cwd too: only a `prepare` plan has none yet.
    if (cached !== undefined && plan.kind === 'cwd' && cached.cwd === plan.cwd) {
      cached.lastUsedAt = now()
      return cached.session
    }
    // Design 003 F3 / 011 L16 / L17: the room's directory (or the bot's own, or its repository) changed since the session
    // opened — it is dropped and opened again on the new cwd; the adapter restarts a session that cannot change
    // directory in place. A session about to get a worktree, or whose old worktree lies in another repository, was
    // deleted by hand, or belongs to a directory that left every repository, is closed through the adapter first: its
    // process runs in a directory that is about to go (the stale entry goes with it).
    if (cached !== undefined) {
      sessions.delete(key)
      if (plan.kind !== 'cwd') {
        releaseCapacity()
        // The old session closes before its directory can go (it runs in it), then the stale entry leaves — the row
        // closure removes the directory of the entry it drops; without one (`onSessionClosed` absent) it is this module's.
        await closeThrough(cached, plan.stale === undefined ? 'session worktree prepared' : 'session worktree replaced')
        if (plan.stale !== undefined) {
          await forgetStored(bot.id, roomId)
          if (deps.onSessionClosed === undefined) await worktrees.remove(plan.stale)
        }
      }
    }
    // One `open` per (bot, room) at a time (design 002 review; another room of the same bot opens its own, design 003): a turn cancelled while its session was still opening
    // gives its slot back before the adapter returns, so the pump may hand the bot its next turn to an `open`
    // that is pending — two processes would be started and the first one orphaned. The next turn waits for the
    // open in flight and takes the session it produces.
    const pending = opening.get(key)
    if (pending !== undefined) {
      const session = await pending
      // The open in flight may have been abandoned (its own turn cancelled while it waited for a slot): this turn opens its own.
      if (session !== undefined) return session
    }
    const run = openSessionOnce(bot, roomId, plan, operationId)
    opening.set(key, run)
    const done = (): void => { opening.delete(key) }
    const released = (): void => {
      done()
      // Design 004 §4.2 (K4): an open that ends without a session stops counting only now (`makeRoomForSession`
      // counted it through `opening` all along) — so its capacity is handed back here, not from inside the open:
      // a waiter woken while the open still counted found the slot taken and waited again, and nothing else
      // would wake it (the late session the forget guard closed was never in `sessions`, so no `freeSlot` /
      // `forgetSession` release follows it). The same holds for a turn that gave up while it waited for a slot,
      // and for one whose wait timed out (#8): the open rejects, nothing was cached, the count drops here.
      releaseCapacity()
    }
    void run.then((session) => {
      if (session === undefined) released()
      else {
        done()
        // Design 011 L1: a turn queued while the trunk was opening waited on `trunkReady`; the session is here now,
        // so the queue hears of it and the head is judged again (a fork, or the trunk itself when the slot is free).
        notifyQueued(key)
        pump(bot.id, roomId)
      }
    }, released)
    return run
  }

  /**
   * Design 011 §4.3: the cwd of a plan — a `prepare` plan's worktree is created here, before the open (the CLI
   * archives transcripts per cwd, the session must be born inside it). `undefined` = the (bot, room) was forgotten
   * meanwhile: the directory went back and no session may open.
   */
  const prepareWorktreeOf = async (bot: BotBackendInput['bot'], roomId: string, plan: CwdPlan): Promise<string | undefined> => {
    if (plan.kind !== 'prepare') return plan.cwd
    const key = keyOf(bot.id, roomId)
    const made = await worktrees.prepare(key, bot, roomId, plan.root, forgetGeneration(key))
    return made === undefined ? undefined : made.cwd
  }

  async function openSessionOnce(bot: BotBackendInput['bot'], roomId: string, plan: CwdPlan, operationId: string): Promise<BackendSession | undefined> {
    const backend = deps.backendFor(bot)
    if (backend === undefined) throw new BotRoomsError('BackendUnavailable', `no backend for agent kind '${bot.agent.kind}'`)
    const key = keyOf(bot.id, roomId)
    if (!(await makeRoomForSession(key, operationId))) {
      log('turn.openAbandoned', { operationId, botId: bot.id, roomId })
      return undefined
    }
    let current: CwdPlan = plan
    let cwd: string | undefined
    // `prepared` = this open made a directory it gives back when no session comes out of it (L25); a cwd on a worktree the
    // row or the prepared table already knows is not this open's to remove.
    let prepared = false
    /** The plan's cwd — a `prepare` plan's worktree first. False = the (bot, room) was forgotten / the bot left while the directory was made and nothing may open. */
    const makeWorktree = async (): Promise<boolean> => {
      cwd = await prepareWorktreeOf(bot, roomId, current)
      prepared = current.kind === 'prepare' && worktrees.isPrepared(key)
      if (current.kind !== 'prepare' || cwd !== undefined) return true
      // The directory went back. A turn still reserved for a member gets a fresh plan under the new generation (Y-4: otherwise it would wedge in its slot); anything else opens nothing.
      if (disposed || deps.roomMembers(roomId)?.includes(bot.id) !== true || recordOf(operationId)?.state !== 'reserved') {
        log('turn.openAbandoned', { operationId, botId: bot.id, roomId, reason: 'worktree discarded' })
        return false
      }
      current = await worktrees.planOf(bot, roomId)
      cwd = await prepareWorktreeOf(bot, roomId, current)
      prepared = current.kind === 'prepare' && worktrees.isPrepared(key)
      if (current.kind === 'prepare' && cwd === undefined) {
        log('turn.openAbandoned', { operationId, botId: bot.id, roomId, reason: 'worktree discarded' })
        return false
      }
      return true
    }
    if (!(await makeWorktree())) return undefined
    // L13: the id + path write failed once — the session lives in the room directory from here on (one reopen, no attempt).
    let fallback = false
    outer: for (;;) {
      // The generation this open starts under: a forget during it makes the result a late open (below).
      const generation = forgetGeneration(key)
      const delays = LIMITS.backendOpenRetryDelaysMs
      let attempt = 0
      let session: BackendSession | undefined
      for (;;) {
        try {
          session = await backend.open({ bot, roomId, cwd }, sinkFor(bot.id, roomId))
          break
        } catch (error) {
          const retryable = error instanceof BackendOpenError && error.retryable
          if (!retryable || attempt >= delays.length) {
            if (prepared && !worktrees.isPrepared(key) && !fallback) {
              // Design 011 L13 (dsh-agent / cli-acp shape): the id landed inside `open`, the row write failed, the adapter
              // closed the session it just made and `worktreeRecordFailed` already gave the directory back — the open is
              // redone once on the room directory and the turn is delivered as usual (no attempt counted).
              fallback = true
              prepared = false
              cwd = cwdOf(bot, roomId)
              log('session.worktreeFallback', { botId: bot.id, roomId, operationId, reason: String(error) })
              continue outer
            }
            // Design 011 L25: the first open failed and no session exists — the directory goes back; the next trigger prepares
            // a new one (a new short id, a new branch; the old branch stays, F3).
            if (prepared) {
              prepared = false
              await worktrees.discard(key, 'backend open failed')
            }
            log('backend.failed', { botId: bot.id, attempt, reason: String(error) })
            throw error
          }
          await sleep(delays[attempt] ?? delays[delays.length - 1] ?? 0)
          attempt += 1
          // Design 004 §4.2: forgotten while the retry waited — the next attempt would be a late open too, so the guard below decides instead.
          if (forgetGeneration(key) !== generation) break
        }
      }
      if (session !== undefined && forgetGeneration(key) === generation) {
        sessions.set(key, { session, botId: bot.id, roomId, cwd, lastUsedAt: now() })
        log('backend.open', { botId: bot.id, roomId, kind: bot.agent.kind })
        return session
      }
      // Design 004 §4.2 (K4 / F6): the (bot, room) was forgotten while this open was in flight. C3 of a history
      // clear (or `remove` / `removeMember`) could only close the cached sessions; this one appeared since.
      // Cached, it would `--resume` the context the human asked to forget, for the whole life of the session.
      log('backend.openForgotten', { botId: bot.id, roomId, opened: session !== undefined })
      if (session !== undefined) await closeThrough({ session, botId: bot.id, roomId, cwd, lastUsedAt: now() }, 'session forgotten')
      // dsh-agent / cli-acp write their session id inside `open`: the entry the forget ran before is removed again (a no-op for stream-json).
      await forgetStored(bot.id, roomId)
      // Design 011 L25: a worktree this open prepared for a session that is now late goes back with it.
      if (prepared) {
        prepared = false
        await worktrees.discard(key, 'session forgotten')
      }
      // Not `reserved` any more (cancelled by C2 meanwhile): nothing is delivered, the caller returns like a
      // `markDelivered` that yielded and the next turn waiting on this open opens its own session. The open's
      // capacity goes back in `openSession` once this promise settles and it stops counting.
      if (disposed || recordOf(operationId)?.state !== 'reserved') return undefined
      // Still `reserved` (reserved after C2): `pump` already put this turn in `slots`, and nobody else would
      // settle or free it — so it opens again under the new generation and is delivered as usual, on the cwd the
      // replaced (bot, room) now deserves (a fresh worktree when it has none; design 011 §4.3).
      current = await worktrees.planOf(bot, roomId)
      if (!(await makeWorktree())) return undefined
    }
  }

  /* ------------------------------------------------------------------ scheduler */

  /**
   * `delivered` + the attempt count. False when the turn was settled while its session was opening
   * (`cancelRoom` / `cancelBot`): the cancel already gave the reservation and the slot back, so the
   * turn must not run — and must not release a second time.
   */
  async function markDelivered(turn: Turn, body: string): Promise<boolean> {
    const at = now()
    let marked = false
    // #1: the body this attempt is delivered with is kept on the record in the same write (a retry overwrites it
    // with its own — 「查看发送内容」 shows what the last attempt was sent).
    await withStorageRetry(() => table.update(turnKey(turn.operationId), (record) => {
      if (record.state !== 'reserved') return record
      marked = true
      return { ...record, state: 'delivered', attempts: record.attempts + 1, lastAttemptAt: at, updatedAt: at, body }
    }), retry)
    if (!marked) {
      log('turn.deliverSkipped', { operationId: turn.operationId, botId: turn.botId, state: recordOf(turn.operationId)?.state })
      return false
    }
    releasePending(1)
    // N7 / §4.1 ⑧: a retry of the same turn drops the previous attempt's ring here, without a push — the
    // `delivered` notify below is its replacement. Rings of the session's other turns stay.
    dropRing(turn.operationId)
    notify(turn.operationId, 'delivered')
    log('turn.delivered', { operationId: turn.operationId, botId: turn.botId })
    return true
  }

  /**
   * Ends a turn that cannot be delivered (F3 / F4 open failure, the bot is gone, I20 the bot left
   * the room, a delivery that crashed): `settle` is the one place the reservation goes back (I17),
   * then the executor writes the notice and continues the chain like for any other end.
   */
  async function endUndelivered(turn: Turn, settlement: { readonly kind: 'failed' | 'cancelled'; readonly reason: string }, countAttempt: boolean): Promise<void> {
    await settle(turn.operationId, settlement, { countAttempt })
    if (disposed) return
    await deps.enqueueSystem(turn.roomId, {
      type: 'turn-finished', roomId: turn.roomId, turnOpId: turn.operationId, error: settlement.reason, state: settlement.kind,
    })
  }

  /**
   * Steps ① of a delivery, shared by the trunk (`deliver`) and a fork (`fork.ts`, design 011 §4.2): the guards that
   * end a turn before any session is touched. False = the turn ended undelivered.
   */
  async function guarded(turn: Turn): Promise<boolean> {
    const bot = deps.bots.get(turn.botId)
    if (bot === undefined) {
      await endUndelivered(turn, { kind: 'failed', reason: 'bot removed' }, true)
      return false
    }
    // I20 holds until delivery: a member removed after the reservation keeps no claim on the room.
    const members = deps.roomMembers(turn.roomId)
    if (members === undefined || !members.includes(turn.botId)) {
      await endUndelivered(turn, { kind: 'cancelled', reason: members === undefined ? 'room removed' : 'bot left the room' }, false)
      return false
    }
    // Design 009 K11 (N6): a history clear does not run through the executor, so a system turn reserved between its C2 and C5 (or after a clear) is caught only here — at delivery, before a session opens, the clear point is certain to exist.
    if (turn.trigger.kind !== 'post' && underClearPoint(turn.roomId, turn.trigger)) {
      await endUndelivered(turn, { kind: 'cancelled', reason: 'history cleared' }, false)
      return false
    }
    return true
  }

  async function deliver(turn: Turn): Promise<void> {
    if (!(await guarded(turn))) return
    const bot = deps.bots.get(turn.botId)
    if (bot === undefined) return
    let session: BackendSession | undefined
    try {
      session = await openSession(bot, turn.roomId, turn.operationId)
    } catch (error) {
      // F3 / F4: open failed after retries → the turn never ran; the attempt still counts (F1's bound), a human may retry.
      await endUndelivered(turn, { kind: 'failed', reason: `backend open failed: ${String(error)}` }, true)
      return
    }
    // The turn ended while it waited for a session slot: `settle` freed its slot already, nothing runs.
    if (session === undefined) return
    await deliverThrough(turn, session, () => { freeSlot(keyOf(turn.botId, turn.roomId), turn.operationId) })
  }

  /**
   * Steps ④–⑥ of a delivery (design 011 §4.2: the trunk and a fork are the same here — `markDelivered` is one
   * call, the record never learns the line). `release` hands the line back once the delivery has left the adapter
   * and the turn is terminal or gone (a turn still `delivered` keeps its line until the executor settles it).
   */
  async function deliverThrough(turn: Turn, session: BackendSession, release: () => void): Promise<void> {
    // Built before the mark: a body that cannot be built (a gone post, an InternalError) fails the attempt while it is
    // still `reserved` (the crash path settles it), instead of marking it delivered with nothing to deliver.
    const turnInput = input(turn)
    if (!(await markDelivered(turn, turnInput.body))) return
    const controller = new AbortController()
    const deliveredAt = now()
    runtime.set(turn.operationId, { controller, deliveredAt, lastActivityAt: deliveredAt, pausedMs: 0, pausedSince: undefined, timer: undefined })
    const deferred = pendingCancels.get(turn.operationId)
    if (deferred !== undefined) { pendingCancels.delete(turn.operationId); controller.abort(deferred) }
    const record = recordOf(turn.operationId)
    if (record !== undefined) arm(turn.operationId, record)
    let settlement: TurnSettlement
    try {
      const result = await session.deliver(turnInput, controller.signal)
      settlement = { kind: 'done', text: cutTailAtCodeUnits(result.text) }
    } catch (error) {
      if (error instanceof TurnCancelled || controller.signal.aborted) {
        const reason = error instanceof TurnCancelled ? error.cause : String(controller.signal.reason)
        // F2 / K12: a timeout — the idle budget (`timeout`) or the wall ceiling (`ceiling`) — is a failure of the
        // turn (error light, retryable), not a human cancel.
        const timedOut = controller.signal.reason === 'timeout' ? 'timeout' : controller.signal.reason === 'ceiling' ? 'ceiling' : undefined
        settlement = timedOut === undefined ? { kind: 'cancelled', reason } : { kind: 'failed', reason: timedOut }
      } else if (error instanceof TurnFailed) {
        settlement = { kind: 'failed', reason: error.reason }
      } else {
        settlement = { kind: 'failed', reason: String(error) }
      }
    }
    const state = runtime.get(turn.operationId)
    // §4.1 ⑥: this attempt's running time is readable only while the runtime exists — the executor's `settle`
    // comes after (rooms), so the done summary's `ranMs` is fixed here, pauses excluded.
    if (state !== undefined) {
      const at = now()
      freezeRing(turn.operationId, at - state.deliveredAt - pausedMsOf(state, at), settlement.kind === 'done')
    }
    runtime.delete(turn.operationId)
    if (state?.timer !== undefined) clearTimeout(state.timer)
    const current = recordOf(turn.operationId)
    // `cancelRoom` / `cancelBot` settled this turn, or `purgeOrphans` deleted it, while its aborted
    // delivery was still inside the adapter, and kept the slot for it (`settle`): a real adapter refuses
    // a second delivery of the same bot until the first has returned (stream-json's in-flight guard,
    // cli-acp's prompt), so the slot passes on only now that this delivery has really left.
    if (!disposed && (current === undefined || TERMINAL.includes(current.state))) {
      release()
      pump(turn.botId, turn.roomId)
    }
    // An aborted turn of a disposing plugin has no executor to report to any more; neither has a turn
    // whose record `purgeOrphans` deleted meanwhile (it released the slot and the cards itself).
    if (disposed || current === undefined) return
    log(`turn.${settlement.kind}`, { operationId: turn.operationId, botId: turn.botId, ...(settlement.kind === 'done' ? {} : { reason: settlement.reason }) })
    // The executor settles, appends the reply and continues the chain (4.1 "回合结束续链").
    await deps.enqueueSystem(turn.roomId, {
      type: 'turn-finished', roomId: turn.roomId, turnOpId: turn.operationId,
      ...(settlement.kind === 'done' ? { output: settlement.text } : { error: settlement.reason, state: settlement.kind }),
    })
  }

  /** Design 011 L5 / the trunk's own crash path: a delivery that threw outside its mapping ends `failed`, its line goes back through `settle`. */
  const onDeliveryCrash = (turn: Turn) => async (error: unknown): Promise<void> => {
    if (disposed) return
    console.error(`bot-rooms.turns: delivery of ${turn.operationId} crashed: ${String(error)}`)
    // The turn may have crashed before or after `markDelivered`; `settle` releases only a still-reserved one.
    // A crash skipped the delivery's own clean-up, so the runtime entry goes here — `settle` would
    // otherwise take the turn for a delivery still inside the adapter and keep the slot for it.
    const crashed = runtime.get(turn.operationId)
    if (crashed?.timer !== undefined) clearTimeout(crashed.timer)
    // §4.1 ⑥: a crashed delivery ends its turn — lines still running close as failed (F12), with the time so far.
    if (crashed !== undefined) {
      const at = now()
      freezeRing(turn.operationId, at - crashed.deliveredAt - pausedMsOf(crashed, at), false)
    }
    runtime.delete(turn.operationId)
    const reason = String(error)
    try {
      await settle(turn.operationId, { kind: 'failed', reason }, { countAttempt: true })
      if (!disposed) await deps.enqueueSystem(turn.roomId, { type: 'turn-finished', roomId: turn.roomId, turnOpId: turn.operationId, error: reason, state: 'failed' })
    } catch (nested) {
      console.error(`bot-rooms.turns: settle failed: ${String(nested)}`)
    }
  }

  /** Design 011 L2 / L9 / M-44: a fork turn that could not run goes back to the head of its FIFO, still `reserved`; the caller pumps (the refusal mark keeps the pump from re-forking). */
  const requeueHead = (turn: Turn): void => {
    const key = keyOf(turn.botId, turn.roomId)
    const queue = fifo.get(key)
    if (queue === undefined) fifo.set(key, [turn])
    else queue.unshift(turn)
  }

  /** Design 011 N1: a fork line goes back here (the fork table is `fork.ts`'s); the waiting turns re-read their reason. */
  const releaseFork = (key: string, operationId: string): void => {
    if (forks.free(key, operationId)) notifyQueued(key)
  }

  const forks = createForkLines({
    log, keyOf, recordOf,
    botOf: (botId) => deps.bots.get(botId),
    backendOf: (botId) => {
      const bot = deps.bots.get(botId)
      return bot === undefined ? undefined : deps.backendFor(bot)
    },
    trunkOf: (key) => sessions.get(key),
    trunkReadyOf: (key) => sessions.has(key) && !opening.has(key),
    forgetGeneration,
    sinkFor,
    guarded,
    deliverThrough,
    requeueHead,
    notifyQueued,
    pump,
    maxForks,
    maxOpen,
    forkRefused,
    forkless,
  })

  /**
   * Design 011 §4.1 / F1: claim as much as the lines allow, in FIFO order, and re-push the queue after every claim —
   * a claim changes what every turn still waiting reads (the new head may fork onto the next free line; the rest
   * read `lines-full` / `trunk-busy`), so the loop goes on until the head can only wait. It stops by itself: each
   * round either returns or takes one turn off the queue, and the fork count is bounded by `maxForks`.
   */
  function pump(botId: string, roomId: string): void {
    const key = keyOf(botId, roomId)
    const queue = fifo.get(key)
    if (queue === undefined) return
    for (;;) {
      if (slots.has(key)) {
        // The trunk is busy — the head becomes a fork line or waits with its reason; it never steps aside for a later
        // turn that could fork (分歧十三), so FIFO order holds for the trunk too.
        const head = queue[0]
        if (head === undefined) return
        const record = recordOf(head.operationId)
        // A finished / replayed head is dropped like the trunk path does below.
        if (record === undefined || record.state !== 'reserved') {
          queue.shift()
          continue
        }
        const decision = lineDecisionOf(forks.decisionInputOf(botId, roomId, record.operationId))
        if (decision.kind !== 'fork') return
        queue.shift()
        forks.claim(key, record.operationId, decision.n)
        lineOf.set(record.operationId, decision.n)
        log('turn.forkClaimed', { operationId: record.operationId, botId, roomId, line: decision.n })
        notifyQueued(key)
        void forks.deliverFork(toTurn(record), decision.n).catch(onDeliveryCrash(toTurn(record)))
        continue
      }
      const turn = queue.shift()
      if (turn === undefined) return
      const record = recordOf(turn.operationId)
      // Second-dequeue protection (F17): a replayed or already finished turn is dropped, not re-delivered.
      if (record === undefined || record.state !== 'reserved') continue
      slots.set(key, turn.operationId)
      // N3: the trunk claim forgets an earlier fork line of the same operationId (a retried fork runs as the trunk).
      lineOf.delete(turn.operationId)
      // The turn behind the new trunk now waits behind a busy one: its reason is pushed, and judged as a fork next round.
      notifyQueued(key)
      void deliver(toTurn(record)).catch((error: unknown) => { void onDeliveryCrash(turn)(error) })
    }
  }

  /* ------------------------------------------------------------------ Facade */

  /**
   * F9 / I19 (and S2 for questions): the pending cards of a turn that ended are answered, never left
   * hanging — `cancelled` for approvals, a deny for questions.
   */
  const answerCardsOf = (operationId: string): void => {
    for (const [callId, entry] of [...resolvers]) {
      if (entry.turnOpId !== operationId) continue
      resolvers.delete(callId)
      entry.resolve('cancelled')
    }
    for (const [callId, entry] of [...questions]) {
      if (entry.turnOpId !== operationId) continue
      questions.delete(callId)
      entry.resolve(QUESTION_TURN_ENDED)
    }
  }

  /**
   * The in-memory state of a live turn that ends outside `settle` (startup step 0): the aborted
   * delivery, its timer, the slot, the cards and — I17 — the reservation of a still-reserved turn.
   */
  function releaseMemoryOf(record: TurnRecord, reason: string): void {
    const state = runtime.get(record.operationId)
    if (state !== undefined) {
      state.controller.abort(reason)
      if (state.timer !== undefined) clearTimeout(state.timer)
      runtime.delete(record.operationId)
    }
    freeSlot(keyOf(record.botId, record.roomId), record.operationId)
    releaseFork(keyOf(record.botId, record.roomId), record.operationId)
    answerCardsOf(record.operationId)
    dropRing(record.operationId)
    // Design 011 N3 / N11: the line and the refusal mark are this process's, like the ring.
    lineOf.delete(record.operationId)
    forkRefused.delete(record.operationId)
    if (record.state === 'reserved') releasePending(1)
  }

  async function settle(operationId: string, settlement: TurnSettlement, opts?: SettleOptions): Promise<boolean> {
    const record = recordOf(operationId)
    if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
    if (TERMINAL.includes(record.state)) return false
    // I17: a turn still `reserved` holds one global reservation that `markDelivered` never released;
    // this is the one place it goes back (F3 / F4, I20, cancel, crash, F17 exhaustion).
    const reserved = record.state === 'reserved'
    const state = runtime.get(operationId)
    const at = now()
    const paused = state === undefined ? 0 : pausedMsOf(state, at)
    const runningMs = record.runningMs + (state === undefined ? 0 : Math.max(0, at - state.deliveredAt - paused))
    // The timer stops here; the runtime entry of a delivery that is still inside the adapter stays until
    // `deliver` returns (it is what tells the end of this function to leave the slot to that delivery).
    if (state?.timer !== undefined) clearTimeout(state.timer)
    const reason = settlement.kind === 'done' ? undefined : settlement.reason
    const countAttempt = opts?.countAttempt === true && reserved
    let written = false
    try {
      await withStorageRetry(() => table.update(turnKey(operationId), (current) => {
        // A settlement that landed while this one read the record (cancelRoom settles while the aborted
        // delivery's `turn-finished` is already queued) is the one that counts: never release twice.
        if (TERMINAL.includes(current.state)) return current
        if (opts?.onlyReserved === true && current.state !== 'reserved') return current
        written = true
        return {
          ...current,
          state: settlement.kind,
          // F3 / F4: an attempt that never reached `markDelivered` is counted here, so `retry` stays bounded by `turnAttemptsMax`.
          attempts: countAttempt ? current.attempts + 1 : current.attempts,
          runningMs,
          updatedAt: at,
          ...(reason === undefined ? {} : { error: reason }),
          // Only a finished reply is judged for hand-off (I5); any other end closes the question.
          handoffEvaluated: settlement.kind === 'done' ? current.handoffEvaluated : true,
        }
      }), retry)
    } catch (error) {
      // `purgeOrphans` deleted the record between the read above and this write: it released the
      // slot, the cards and the reservation itself, so there is nothing left to settle.
      if (recordOf(operationId) === undefined) return false
      throw error
    }
    if (!written) return false
    if (reserved) {
      releasePending(1)
      // A turn that ends `reserved` never ran on any line: a fork claimed whose open was refused (L2) and was then cancelled
      // keeps no 「分叉 n」 badge — a delivered one keeps it until its ring goes (N3 / §4.6).
      lineOf.delete(operationId)
    }
    answerCardsOf(operationId)
    // §4.1 ⑥ / F11: only a settlement that beat the delivery's return (cancelRoom / cancelBot) still finds running
    // lines — they close as failed here; the `ranMs` a done turn got in `deliver` is kept. A pending push dies
    // here, so the terminal event below is the one that carries the frozen ring.
    freezeRing(operationId, undefined, settlement.kind === 'done')
    notify(operationId, settlement.kind)
    // F17: a replayed turn that ended frees its replay slot for the next one.
    if (replaying.delete(operationId)) admitReplay()
    // A delivery that is still inside the adapter keeps the slot until it has returned (`deliver`
    // releases it there): `cancelRoom` / `cancelBot` abort and settle before the adapter lets go, and
    // a pump from here would hand the bot's next turn to an adapter that refuses it as a second
    // in-flight turn (or, with cli-acp, to the cancel of the first). Read after the write, so a
    // delivery that left meanwhile is the one that released the slot itself.
    if (runtime.has(operationId)) return true
    freeSlot(keyOf(record.botId, record.roomId), operationId)
    // Design 011 N1 / N11: a fork line goes back with its turn's settlement (a fork still inside the adapter keeps
    // it until `deliverThrough` returns, like the slot above); the turn's refusal mark ends with the turn.
    releaseFork(keyOf(record.botId, record.roomId), operationId)
    forkRefused.delete(operationId)
    pump(record.botId, record.roomId)
    return true
  }

  /**
   * F17 startup replay, ≤ `replayConcurrencyMax` in flight (design 5.2): the next reserved turn is
   * handed to the FIFO only when a replayed one has ended (`settle` calls back). The per-bot slot
   * still serializes a bot's own turns on top of this.
   */
  function admitReplay(): void {
    while (replaying.size < LIMITS.replayConcurrencyMax && replayQueue.length > 0) {
      const turn = replayQueue.shift()
      if (turn === undefined) return
      if (recordOf(turn.operationId)?.state !== 'reserved') continue
      replaying.add(turn.operationId)
      void module.pushFifo([turn]).catch((error: unknown) => {
        replaying.delete(turn.operationId)
        console.error(`bot-rooms.turns: replay of ${turn.operationId} failed: ${String(error)}`)
        admitReplay()
      })
    }
  }

  /* ------------------------------------------------------------------ removal (design 002 R3 / B3 / startup step 0) */

  /** Takes the queued turns matching `drop` out of both queues before any settle pumps a bot. */
  function dropQueued(drop: (turn: Pick<Turn, 'roomId' | 'botId'>) => boolean): void {
    for (const [botId, queue] of [...fifo]) {
      const kept = queue.filter((turn) => !drop(turn))
      if (kept.length === 0) fifo.delete(botId)
      else fifo.set(botId, kept)
    }
    for (const operationId of [...replaying]) {
      const record = recordOf(operationId)
      if (record !== undefined && drop(record)) replaying.delete(operationId)
    }
    replayQueue = replayQueue.filter((turn) => !drop(turn))
    admitReplay()
  }

  /**
   * `cancelRoom` / `cancelBot`: every live turn matching `pick` is aborted (a delivered one) and then
   * settled here, not through the executor — a deleted room drops `turn-finished` (design 002 review A),
   * and a settle that lands twice is a no-op on the terminal record.
   */
  async function cancelWhere(pick: (owner: Pick<TurnRecord, 'roomId' | 'botId'>) => boolean, reason: string): Promise<void> {
    dropQueued(pick)
    const live = table.list().filter((record) => pick(record) && !TERMINAL.includes(record.state))
    for (const record of live) {
      // A reserved turn settles here — unless `markDelivered` landed since the listing, then it is live like the next line.
      if (record.state === 'reserved' && await settle(record.operationId, { kind: 'cancelled', reason }, { onlyReserved: true })) continue
      // Delivered: aborted now or at its registration (#27's window), and settled here regardless — a deleted room
      // drops the executor's `turn-finished`, so the terminal record must not wait for it.
      abortOrDefer(record.operationId, reason)
      await settle(record.operationId, { kind: 'cancelled', reason })
    }
  }

  /**
   * Design 003: a cached session leaves through the adapter's `disposeRoom` (its process goes, the stored
   * session id stays); an adapter without it, or a bot that is gone, gets the session's own cancel. Never throws.
   */
  async function closeThrough(cached: CachedSession, reason: string): Promise<void> {
    const bot = deps.bots.get(cached.botId)
    const backend = bot === undefined ? undefined : deps.backendFor(bot)
    if (backend?.disposeRoom !== undefined) {
      await backend.disposeRoom(cached.botId, cached.roomId).catch((error: unknown) => { log('backend.disposeRoomFailed', { botId: cached.botId, roomId: cached.roomId, reason: String(error) }) })
      return
    }
    await cached.session.cancel(reason).catch((error: unknown) => { log('backend.cancelFailed', { botId: cached.botId, roomId: cached.roomId, reason: String(error) }) })
  }

  /**
   * The stored half of a closed session (#7): bounded storage retries, then the error propagates — the callers
   * that need the entry gone (`clearHistory`, before its commit point) reject, the ones with a backstop log it.
   */
  async function forgetStored(botId: string, roomId: string): Promise<void> {
    await withStorageRetry(async () => { await deps.onSessionClosed?.(botId, roomId) }, retry)
  }

  const module: TurnsModule = {
    snapshotOf,
    recordOf,
    pendingCount: () => pending,
    slotOf: (botId, roomId) => slots.get(keyOf(botId, roomId)),
    hasPending: (botId, roomId) => {
      if (roomId !== undefined) return slots.has(keyOf(botId, roomId)) || forks.countOf(keyOf(botId, roomId)) > 0 || (fifo.get(keyOf(botId, roomId))?.length ?? 0) > 0
      // Without a room: any room of the bot (the keys are the pair, so a prefix scan is exact).
      for (const key of slots.keys()) if (key.startsWith(BOT_PREFIX(botId))) return true
      for (const key of forks.keys()) if (key.startsWith(BOT_PREFIX(botId))) return true
      for (const [key, queue] of fifo) if (key.startsWith(BOT_PREFIX(botId)) && queue.length > 0) return true
      return false
    },

    async reserve(trigger, botIds, snapshots, opts: ReserveOptions | undefined) {
      const members = deps.roomMembers(trigger.roomId)
      if (members === undefined) throw new BotRoomsError('NotMember', `room ${trigger.roomId} not found`)
      for (const botId of botIds) {
        if (!members.includes(botId)) throw new BotRoomsError('NotMember', `${botId} is not a member of ${trigger.roomId}`)
      }
      const existing: Turn[] = []
      const fresh: string[] = []
      for (const botId of botIds) {
        const operationId = operationIdFor(trigger, botId)
        if (recordOf(operationId) === undefined) fresh.push(botId)
        else existing.push(toTurn(recordOf(operationId) as TurnRecord))
      }
      if (fresh.length === 0) return existing
      if (opts?.preReserved === true) {
        if (pending < fresh.length) throw new BotRoomsError('InternalError', `pending ${pending} < ${fresh.length} (preReserved)`)
      } else if (!module.addPending(fresh.length)) {
        throw new BotRoomsError('GlobalTurnQueueFull', `${pending + fresh.length} > ${LIMITS.globalPendingTurnsMax}`)
      }
      const at = now()
      const written: string[] = []
      const created: Turn[] = []
      try {
        for (const botId of fresh) {
          const operationId = operationIdFor(trigger, botId)
          const context = snapshots?.get(botId) ?? (trigger.kind === 'handoff_result' ? '' : snapshotOf(trigger.roomId, botId))
          const record: TurnRecord = {
            operationId, roomId: trigger.roomId, botId, trigger, state: 'reserved', attempts: 0, context, contextVersion: 0,
            runningMs: 0, handoffEvaluated: trigger.kind === 'handoff_result', handedTo: [], depth: opts?.depth ?? turnDepth(trigger), createdAt: at, updatedAt: at,
          }
          await withStorageRetry(() => table.create(turnKey(operationId), record), retry)
          written.push(operationId)
          created.push(toTurn(record))
        }
      } catch (error) {
        for (const operationId of written) await table.delete(turnKey(operationId)).catch(() => false)
        if (opts?.preReserved !== true) releasePending(fresh.length)
        throw error
      }
      for (const turn of created) {
        notify(turn.operationId, 'reserved')
        log('turn.reserved', { operationId: turn.operationId, botId: turn.botId, trigger: trigger.kind, bytes: turn.context?.length ?? 0 })
      }
      return [...existing, ...created]
    },

    async pushFifo(turns) {
      if (pending < turns.length) {
        releasePending(Math.min(pending, turns.length))
        throw new BotRoomsError('InternalError', `pending ${pending} < ${turns.length} turns to push`)
      }
      for (const turn of turns) {
        if (turn.state !== 'reserved') continue
        const key = keyOf(turn.botId, turn.roomId)
        let queue = fifo.get(key)
        if (queue === undefined) {
          queue = []
          fifo.set(key, queue)
        }
        queue.push(turn)
      }
      // One pump per (bot, room): a bot's rooms are delivered in parallel (design 003 N3).
      for (const turn of turns) {
        if (turn.state !== 'reserved') continue
        pump(turn.botId, turn.roomId)
        // Design 011 F7: the `reserved` event of `reserve` went out before this push, so a turn the pump just
        // left queued (its trunk busy) tells its reason only now; a forked head is out of the FIFO and silent here.
        notifyQueued(keyOf(turn.botId, turn.roomId))
      }
    },

    addPending(count) {
      if (pending + count > LIMITS.globalPendingTurnsMax) return false
      pending += count
      return true
    },
    releasePending,

    settle,

    async markHanded(operationId, handedTo) {
      const record = recordOf(operationId)
      if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
      const merged = [...new Set([...record.handedTo, ...handedTo])]
      await withStorageRetry(() => table.update(turnKey(operationId), (current) => ({
        ...current, handedTo: merged, handoffEvaluated: true, updatedAt: now(),
      })), retry)
    },

    async resolveApproval(callId, outcome) {
      const entry = resolvers.get(callId)
      if (entry === undefined) throw new BotRoomsError('UnknownApproval', callId)
      resolvers.delete(callId)
      resumeTimer(entry.turnOpId)
      entry.resolve(outcome)
    },

    async resolveQuestion(callId, outcome) {
      const entry = questions.get(callId)
      if (entry === undefined) throw new BotRoomsError('UnknownQuestion', callId)
      questions.delete(callId)
      resumeTimer(entry.turnOpId)
      entry.resolve(outcome)
    },

    refuseRetryBeforeClear,

    retryRefused: (operationId) => {
      const record = recordOf(operationId)
      return record !== undefined && underClearPoint(record.roomId, record.trigger)
    },

    triggerSeqOf: (operationId) => {
      const record = recordOf(operationId)
      return record === undefined ? undefined : triggerSeqOf(record.trigger)
    },

    // Design 008 K5 / K6: a fresh copy each call — the caller may hold it while the ring moves on; frozen once
    // the turn ended (N5), absent for a turn that never signalled, was evicted (N7) or predates this process (N3).
    activityOf: (operationId) => activity.get(operationId)?.ring.snapshot(),
    updatedAtOf: (operationId) => recordOf(operationId)?.updatedAt,
    /**
     * Design 011 N3 / F7: the line-dependent keys of a board entry, read from memory at push time. A `reserved` turn
     * behind a busy trunk carries its `queuedReason` (a fork turn is claimed before it is delivered, so a reserved
     * entry never carries `fork`); a delivered or terminal one carries `fork` when it runs on a fork line. Neither
     * after a restart (§10-1).
     */
    lineOf: (operationId) => {
      const record = recordOf(operationId)
      if (record === undefined) return undefined
      if (record.state !== 'reserved') return lineOf.has(operationId) ? { fork: lineOf.get(operationId) } : undefined
      const key = keyOf(record.botId, record.roomId)
      if (!slots.has(key)) return undefined
      // A reserved turn outside the FIFO is not waiting behind anything: it is being pushed (reserve notifies before
      // `pushFifo`) or claimed as a fork whose open is in flight — no reason to show either way.
      const queue = fifo.get(key) ?? []
      if (!queue.some((turn) => turn.operationId === operationId)) return undefined
      const head = queue.find((turn) => recordOf(turn.operationId)?.state === 'reserved')?.operationId === operationId
      const reason = queuedReasonOf({ ...forks.decisionInputOf(record.botId, record.roomId, operationId), head })
      return reason === undefined ? undefined : { queuedReason: reason }
    },

    // Design 011 N7 / L13: the prepared-worktree window `host/session-row.ts` closes when the session id lands.
    preparedWorktreeOf: (botId, roomId) => worktrees.preparedOf(botId, roomId),
    worktreeRecorded: (botId, roomId) => { worktrees.recorded(botId, roomId) },
    // Design 011 L1: the trunk's id landed in the row (`onSession`) — for stream-json that is what makes the trunk forkable
    // (`forkReady`), so the queue behind it is re-pushed and judged again instead of waiting for the trunk's turn to end.
    sessionIdLanded: (botId, roomId) => {
      notifyQueued(keyOf(botId, roomId))
      pump(botId, roomId)
    },
    async worktreeRecordFailed(botId, roomId) {
      const key = keyOf(botId, roomId)
      // The session (stream-json's, whose id lands inside its first delivery) must not run on in the directory that goes.
      const cached = sessions.get(key)
      if (cached !== undefined) {
        sessions.delete(key)
        releaseCapacity()
        await closeThrough(cached, 'session worktree discarded')
      }
      await worktrees.forget(key, 'session record failed')
      worktrees.refuse(key)
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    acquireSlot(botId, roomId) {
      const key = keyOf(botId, roomId)
      if (slots.has(key)) return false
      slots.set(key, '')
      return true
    },

    async retry(operationId) {
      const record = recordOf(operationId)
      if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
      // D3: a deleted bot never opens a session again, so its failed turn has nothing to retry into.
      if (deps.bots.get(record.botId) === undefined) throw new BotRoomsError('BotNotFound', record.botId)
      // Design 004 F13: a turn triggered before the clear point is refused whatever its terminal state (cancelled too).
      refuseRetryBeforeClear(operationId)
      if (record.state === 'done' || !TERMINAL.includes(record.state)) throw new BotRoomsError('InternalError', `${operationId} is ${record.state}`)
      // A fresh attempt inherits no abort deferred for the previous one (#27).
      pendingCancels.delete(operationId)
      if (record.attempts >= LIMITS.turnAttemptsMax) throw new BotRoomsError('InternalError', `${operationId}: attempts ${record.attempts} >= ${LIMITS.turnAttemptsMax}`)
      if (!module.addPending(1)) throw new BotRoomsError('GlobalTurnQueueFull', 'retry')
      const context = record.trigger.kind === 'handoff_result' ? '' : snapshotOf(record.roomId, record.botId)
      const at = now()
      try {
        await withStorageRetry(() => table.update(turnKey(operationId), (current) => ({
          ...current, state: 'reserved', context, contextVersion: current.contextVersion + 1,
          handoffEvaluated: current.trigger.kind === 'handoff_result', handedTo: [], error: undefined, updatedAt: at,
        })), retry)
      } catch (error) {
        releasePending(1)
        throw error
      }
      notify(operationId, 'reserved')
      await module.pushFifo([toTurn(recordOf(operationId) as TurnRecord)])
    },

    async cancel(operationId) {
      const record = recordOf(operationId)
      if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
      if (record.state === 'reserved') {
        // `settle` releases the reservation of a still-reserved turn (I17, one settlement entry) — unless
        // `markDelivered` landed in between: then the turn is live and is cancelled as one, below.
        if (await settle(operationId, { kind: 'cancelled', reason: 'cancelled by user' }, { onlyReserved: true })) return
      }
      // A turn that ended on its own meanwhile (or was settled by a structural cancel) is a no-op: the executor
      // settles and reports the abort below, never a second settlement, and no abort waits for a later retry.
      if (TERMINAL.includes(recordOf(operationId)?.state ?? 'cancelled')) return
      abortOrDefer(operationId, 'cancelled by user')
    },

    async cancelRoom(roomId, reason = 'room removed') {
      await cancelWhere((owner) => owner.roomId === roomId, reason)
    },

    async cancelBot(botId) {
      await cancelWhere((owner) => owner.botId === botId, 'bot removed')
    },

    async purgeOrphans(roomIds) {
      let purged = 0
      // No `settle` here: it pumps the bot, and a pump at startup step 0 would deliver outside F17's budget.
      dropQueued((turn) => !roomIds.has(turn.roomId))
      for (const record of table.list()) {
        if (roomIds.has(record.roomId)) continue
        const operationId = record.operationId
        releaseMemoryOf(record, 'room removed')
        await withStorageRetry(() => table.delete(turnKey(operationId)), retry)
        purged += 1
        log('turn.purged', { operationId, roomId: record.roomId, state: record.state })
      }
      return purged
    },

    async settleOrphanBots(botIds) {
      let settled = 0
      for (const record of table.list()) {
        if (botIds.has(record.botId) || TERMINAL.includes(record.state)) continue
        releaseMemoryOf(record, 'bot removed')
        const at = now()
        await withStorageRetry(() => table.update(turnKey(record.operationId), (current) => (
          TERMINAL.includes(current.state) ? current : { ...current, state: 'cancelled', error: 'bot removed', handoffEvaluated: true, updatedAt: at }
        )), retry)
        settled += 1
        log('turn.orphanBotSettled', { operationId: record.operationId, botId: record.botId, roomId: record.roomId, state: record.state })
      }
      return settled
    },

    async forgetBot(botId) {
      // The queue leaves the map first: a settle pumps the (bot, room) and would deliver the next queued turn.
      dropQueued((turn) => turn.botId === botId)
      for (const turn of table.list()) {
        if (turn.botId === botId && turn.state === 'reserved') await settle(turn.operationId, { kind: 'cancelled', reason: 'bot removed' })
      }
      // Design 004 §4.2 (K4), the third removal path next to `remove` / `removeMember`: an open still in flight for
      // the bot has no cached entry to close — its generation moves on, so the session it produces is closed on arrival
      // instead of being cached for a bot that no longer exists. The key is `bot\u0000room`, so the prefix names the bot exactly.
      for (const key of opening.keys()) {
        if (key.startsWith(BOT_PREFIX(botId))) forget(key)
      }
      for (const [key, cached] of [...sessions]) {
        if (!key.startsWith(BOT_PREFIX(botId))) continue
        forget(key)
        sessions.delete(key)
        releaseCapacity()
        await cached.session.cancel('bot removed').catch((error: unknown) => { log('backend.cancelFailed', { botId, roomId: cached.roomId, reason: String(error) }) })
      }
      // Design 008 §4.1 ⑧ / F17: the bot's summaries go with it. `forgetSession` (removeMember, clearHistory) keeps
      // them on purpose — the folded-away replies keep their summaries, bounded by the LRU and gone on restart.
      for (const [operationId, entry] of [...activity]) if (entry.botId === botId) dropRing(operationId)
      // Design 011: the bot's line marks go the same way, and its keys are no longer `forkless` (the next session re-probes).
      for (const record of table.list()) {
        if (record.botId !== botId) continue
        lineOf.delete(record.operationId)
        forkRefused.delete(record.operationId)
      }
      for (const key of [...forkless.keys()]) if (key.startsWith(BOT_PREFIX(botId))) forkless.delete(key)
      // Design 011 §4.4: the bot's worktrees go BY ROW — every entry's `worktreePath`, the sessions the cap evicted
      // included (they are not in `sessions` above; N7 keeps their id and directory). Runs before `backends.forgetBot`
      // deletes the row (`host/app` `afterRemove`). A prepared worktree of an open still in flight goes too.
      for (const entry of deps.sessionEntriesOf?.(botId) ?? []) {
        if (entry.worktreePath !== undefined) await worktrees.remove(entry.worktreePath)
      }
      await worktrees.forgetWhere((key) => key.startsWith(BOT_PREFIX(botId)), 'bot removed')
    },

    async forgetSession(botId, roomId) {
      const key = keyOf(botId, roomId)
      // Design 011 L2: a replaced session probes forking again.
      forkless.delete(key)
      // Design 004 §4.2: whether or not a session is cached, an open in flight for this key is forgotten too.
      forget(key)
      const cached = sessions.get(key)
      sessions.delete(key)
      releaseCapacity()
      if (cached !== undefined) await closeThrough(cached, 'session closed')
      // The row entry leaves first (its directory goes with it through the row closure, Z-1); then this module's own
      // prepared worktree of the key, if the id never landed. A replaced session gets a fresh worktree (design 011 §4.3).
      await forgetStored(botId, roomId)
      await worktrees.forget(key, 'session replaced')
    },

    async forgetRoom(roomId) {
      const botIds: string[] = []
      for (const [key, cached] of [...sessions]) {
        if (cached.roomId !== roomId) continue
        forget(key)
        sessions.delete(key)
        releaseCapacity()
        botIds.push(cached.botId)
        await closeThrough(cached, 'room removed')
      }
      // Design 004 §4.2: an open still in flight for the room has no cached entry to close — its generation moves on, so the session it produces is closed on arrival (K4). The key is `bot\u0000room`, so the suffix names the room exactly.
      for (const key of opening.keys()) {
        if (key.endsWith(`\u0000${roomId}`)) forget(key)
      }
      for (const botId of botIds) await forgetStored(botId, roomId)
      // Design 011 §4.3: every key of the room forgets its prepared worktree (an open still in flight) and its marks.
      await worktrees.forgetWhere((key) => key.endsWith(`\u0000${roomId}`), 'room removed')
      // Design 008 §4.1 ⑧ / F17: every ring of the room goes with it, whatever bot holds it.
      for (const [operationId, entry] of [...activity]) if (entry.roomId === roomId) dropRing(operationId)
      // Design 011: the room's line marks and its keys' `forkless` go the same way.
      for (const record of table.list()) {
        if (record.roomId !== roomId) continue
        lineOf.delete(record.operationId)
        forkRefused.delete(record.operationId)
      }
      for (const key of [...forkless.keys()]) if (key.endsWith(`\u0000${roomId}`)) forkless.delete(key)
    },

    get: (operationId) => {
      const record = recordOf(operationId)
      return record === undefined ? undefined : toTurn(record)
    },
    list: (roomId) => table.list().filter((record) => roomId === undefined || record.roomId === roomId).map(toTurn),

    async recover() {
      pending = 0
      replayQueue = []
      replaying.clear()
      const records = table.list()
      const reserved: Turn[] = []
      const exhausted: TurnRecord[] = []
      for (const record of records) {
        if (record.state !== 'reserved') continue
        // Every reserved turn holds one reservation, replayed or not (I17: `settle` gives each back exactly one).
        pending += 1
        if (record.attempts < LIMITS.turnAttemptsMax) reserved.push(toTurn(record))
        else exhausted.push(record)
      }
      // F17: a turn that used up its replays is settled `failed` with a notice, never left `reserved` for the UI to spin on.
      for (const record of exhausted) {
        await settle(record.operationId, { kind: 'failed', reason: `replayed ${String(record.attempts)} times without a reply` })
        await deps.enqueueSystem(record.roomId, {
          type: 'system-post', roomId: record.roomId,
          text: `${botName(record.botId)} 的回合重放 ${String(LIMITS.turnAttemptsMax)} 次仍未完成，已标记失败（回合 ${record.operationId}）`,
        })
      }
      if (reserved.length > 0) {
        log('turn.replay', { count: reserved.length })
        replayQueue = [...reserved]
        admitReplay()
      }
      // F18: a `delivered` turn at startup is settled at once through `probeReply`, never assumed failed.
      for (const record of records) {
        if (record.state !== 'delivered') continue
        const bot = deps.bots.get(record.botId)
        const backend = bot === undefined ? undefined : deps.backendFor(bot)
        const probe = bot === undefined || backend === undefined
          ? { kind: 'unreadable' as const }
          : await backend.probeReply(bot, record.operationId).catch(() => ({ kind: 'unreadable' as const }))
        if (probe.kind === 'text') {
          await deps.enqueueSystem(record.roomId, { type: 'turn-finished', roomId: record.roomId, turnOpId: record.operationId, output: cutTailAtCodeUnits(probe.text) })
        } else if (probe.kind === 'none') {
          await deps.enqueueSystem(record.roomId, { type: 'turn-finished', roomId: record.roomId, turnOpId: record.operationId, error: 'no reply found after restart', state: 'failed' })
        } else {
          await settle(record.operationId, { kind: 'unknown', reason: 'reply could not be read after restart' })
          await deps.enqueueSystem(record.roomId, {
            type: 'system-post', roomId: record.roomId, text: `无法确认 ${botName(record.botId)} 是否已回复（回合 ${record.operationId}）`,
          })
        }
      }
    },

    async dispose() {
      disposed = true
      replayQueue = []
      replaying.clear()
      pendingCancels.clear()
      for (const [, state] of runtime) {
        state.controller.abort('plugin disposed')
        if (state.timer !== undefined) clearTimeout(state.timer)
      }
      runtime.clear()
      for (const [callId, entry] of [...resolvers]) {
        resolvers.delete(callId)
        entry.resolve('cancelled')
      }
      for (const [callId, entry] of [...questions]) {
        questions.delete(callId)
        entry.resolve({ kind: 'denied', message: 'the plugin was unloaded before the question was answered' })
      }
      for (const [, cached] of sessions) await cached.session.cancel('plugin disposed').catch(() => undefined)
      sessions.clear()
      // Nothing settles after a dispose (the room executor that would land `turn-finished` is gone next):
      // a slot or queue entry left by an in-flight turn would keep `hasPending` true forever, and the
      // CLI adapters postpone their idle dispose on exactly that flag.
      slots.clear()
      fifo.clear()
      // Every waiting open wakes, sees the dispose, and ends without opening (design 003 R0).
      for (const wake of capacityWaiters.splice(0)) wake()
      pending = 0
      // Design 008 N3 / F16: the rings are this process's only — their pending pushes die with them.
      for (const operationId of [...activity.keys()]) dropRing(operationId)
      historyOf.clear()
      // Design 011: the fork lines, the badges and the refusal marks are memory too (a fork still inside its adapter
      // ends with the abort above; its line is nobody's to take any more).
      forks.clear()
      lineOf.clear()
      forkRefused.clear()
      forkless.clear()
      // Design 011 §4.6: the prepared-worktree window and the per-directory marks are this process's; a directory whose
      // id never landed is the startup sweep's (§4.4 ③), nothing is removed here.
      worktrees.dispose()
    },
  }

  return module
}
