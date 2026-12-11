/**
 * host/turns (design 2.2, 3.4 `TurnsFacade`, I2, I3, I17, I19, I20; 4.1 scheduler; A5 F1–F5, F9,
 * F17, F18): table `turns`, the per-bot slot, the global pending counter, the per-bot FIFOs and the
 * approval resolvers. The scheduler delivers a reserved turn through `BotBackend` and reports the
 * outcome to the room executor through `enqueueSystem(turn-finished)`; the executor settles the turn
 * (terminal write, F9 resolver sweep, slot release) and appends the reply post. Nothing here is
 * awaited from inside an executor except the plain Facade methods.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { ApprovalOutcome } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import {
  buildTurnBody, catchUpLines, cutTailAtCodeUnits, fitCatchUp, operationIdFor,
  type ItemStatus, type Post, type RoomMessage, type Turn, type TurnState, type TurnTrigger,
} from '../../shared/domain/index.ts'
import type { BotsFacade, ReserveOptions, TurnsFacade, TurnSettlement } from '../facade.ts'
import { newId } from '../ids.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BackendStatus, type BotBackend, type BotBackendInput, type HistoryReader, type TurnInput,
} from '../ports.ts'
import { toTurn, turnKey, type Storage, type TurnRecord } from '../storage/index.ts'
import { withStorageRetry, type Sleeper, type RetryOptions } from '../storage/retry.ts'

export interface MailInfo {
  readonly type: 'handoff' | 'handoff_result'
  readonly fromBotId: string
  readonly toBotId: string
  readonly srcTurnOpId: string
  readonly reason: string | undefined
}

export interface WakeInfo {
  readonly itemTitle: string
  readonly itemStatus: ItemStatus
  readonly note: string
}

export interface TurnsDeps {
  readonly storage: Pick<Storage, 'turns'>
  readonly bots: Pick<BotsFacade, 'get'>
  /** Member ids of the room, undefined when the room is missing (I20). */
  readonly roomMembers: (roomId: string) => readonly string[] | undefined
  readonly roomName: (roomId: string) => string
  readonly roomDefaultWorkingDir: (roomId: string) => string | undefined
  readonly history: HistoryReader
  readonly postOf: (postId: string) => Post | undefined
  readonly mailOf: (mailId: string) => MailInfo | undefined
  readonly wakeOf: (eventId: string) => WakeInfo | undefined
  /** The adapter for the bot's `AgentRef`; undefined = no backend for that kind. */
  readonly backendFor: (bot: BotBackendInput['bot']) => BotBackend | undefined
  /** `rooms.enqueue(cmd, 'system')`; never awaited from inside an executor (I18). */
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  readonly now?: (() => number) | undefined
  readonly sleep?: Sleeper | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface TurnsModule extends TurnsFacade {
  /** Step 1.5 catch-up snapshot for one bot of a room (I4 / I11); throws HistoryUnreadable. */
  snapshotOf(roomId: string, botId: string): string
  recordOf(operationId: string): TurnRecord | undefined
  pendingCount(): number
  /** operationId of the bot's delivered turn, if any (BotLight / I2). */
  slotOf(botId: string): string | undefined
  /** Whether the bot has a queued or running turn (a backend idle dispose checks this first, design 4.3). */
  hasPending(botId: string): boolean
  /** 5.3 startup: rebuild the pending count, replay `reserved`, settle `delivered` through `probeReply` (F17 / F18). */
  recover(): Promise<void>
  dispose(): Promise<void>
}

interface Runtime {
  readonly controller: AbortController
  readonly deliveredAt: number
  pausedMs: number
  pausedSince: number | undefined
  timer: ReturnType<typeof setTimeout> | undefined
}

interface ResolverEntry {
  readonly resolve: (outcome: ApprovalOutcome) => void
  readonly turnOpId: string
}

const TERMINAL: readonly TurnState[] = ['done', 'failed', 'cancelled', 'unknown']

export function createTurns(deps: TurnsDeps): TurnsModule {
  const table = deps.storage.turns
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) }))
  const retry: RetryOptions = { sleep: deps.sleep }
  const log = deps.log ?? (() => undefined)

  let pending = 0
  let disposed = false
  const slots = new Map<string, string>()
  const fifo = new Map<string, Turn[]>()
  const resolvers = new Map<string, ResolverEntry>()
  const listeners = new Set<(turnOpId: string, state: TurnState) => void>()
  const sessions = new Map<string, { readonly session: BackendSession }>()
  const runtime = new Map<string, Runtime>()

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
  const releasePending = (count: number): void => {
    pending = Math.max(0, pending - count)
  }
  const botName = (botId: string): string => deps.bots.get(botId)?.name ?? botId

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
    return { id: post.id, roomId: post.roomId, seq: post.seq, author: post.author, text: post.text, createdAt: post.createdAt, turns }
  }

  function input(turn: Turn): TurnInput {
    const roomName = deps.roomName(turn.roomId)
    const name = botName(turn.botId)
    const catchUp = turn.context ?? ''
    switch (turn.trigger.kind) {
      case 'post': {
        const post = deps.postOf(turn.trigger.postId)
        if (post === undefined) throw new BotRoomsError('InternalError', `post ${turn.trigger.postId} of turn ${turn.operationId} is gone`)
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body: buildTurnBody({ roomName, botName: name, original: messageOf(post), catchUp }) }
      }
      case 'handoff': {
        const post = deps.postOf(turn.trigger.fromPostId)
        if (post === undefined) throw new BotRoomsError('InternalError', `post ${turn.trigger.fromPostId} of turn ${turn.operationId} is gone`)
        const mail = deps.mailOf(turn.trigger.mailId)
        const body = buildTurnBody({
          roomName, botName: name, original: messageOf(post), catchUp,
          handoff: { requesterName: mail === undefined ? name : botName(mail.fromBotId), handoffId: turn.trigger.mailId },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
      case 'handoff_result': {
        const mail = deps.mailOf(turn.trigger.mailId)
        const original: RoomMessage = { id: turn.trigger.mailId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp: '',
          handoffRejected: { fromName: mail === undefined ? name : botName(mail.fromBotId), reason: mail?.reason },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp: '', body }
      }
      case 'wake': {
        const wake = deps.wakeOf(turn.trigger.eventId)
        const original: RoomMessage = { id: turn.trigger.eventId, roomId: turn.roomId, seq: 0, author: { kind: 'system' }, text: wake?.note ?? '', createdAt: now(), turns: [] }
        const body = buildTurnBody({
          roomName, botName: name, original, catchUp,
          wake: wake ?? { itemTitle: turn.trigger.eventId, itemStatus: 'working', note: '' },
        })
        return { operationId: turn.operationId, trigger: turn.trigger, catchUp, body }
      }
    }
  }

  function turnDepth(trigger: TurnTrigger): number {
    if (trigger.kind !== 'handoff' && trigger.kind !== 'handoff_result') return 0
    const mail = deps.mailOf(trigger.mailId)
    const source = mail === undefined ? undefined : recordOf(mail.srcTurnOpId)
    return trigger.kind === 'handoff' ? (source?.depth ?? 0) + 1 : source?.depth ?? 0
  }

  /* ------------------------------------------------------------------ running time (F2 / C11) */

  function startTimer(operationId: string, record: TurnRecord): void {
    const state = runtime.get(operationId)
    if (state === undefined) return
    const elapsed = now() - state.deliveredAt - state.pausedMs - (state.pausedSince === undefined ? 0 : now() - state.pausedSince)
    const remaining = Math.max(0, LIMITS.turnRunMaxMs - record.runningMs - elapsed)
    state.timer = setTimeout(() => {
      log('turn.timeout', { operationId })
      state.controller.abort('timeout')
    }, remaining)
    state.timer.unref?.()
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
    if (state.pausedSince !== undefined) {
      state.pausedMs += now() - state.pausedSince
      state.pausedSince = undefined
    }
    const record = recordOf(operationId)
    if (record !== undefined) startTimer(operationId, record)
  }

  /* ------------------------------------------------------------------ backends */

  function sinkFor(botId: string): BackendSink {
    return {
      onStatus: (state: BackendStatus) => {
        if (state.kind === 'error') log('backend.status', { botId, reason: state.reason })
      },
      onApproval: (request) => {
        const owner = slots.get(botId)
        const target = (owner !== undefined ? recordOf(owner) : undefined) ?? (request.turnOpId.length > 0 ? recordOf(request.turnOpId) : undefined)
        const callId = request.callId.length > 0 ? request.callId : newId('call')
        // F8: no live turn owns the request → fail closed (`unavailable`), never a default allow.
        if (target === undefined) return Promise.resolve('unavailable' as const)
        const promise = new Promise<ApprovalOutcome>((resolve) => {
          resolvers.set(callId, { resolve, turnOpId: target.operationId })
        })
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
        })
        return promise
      },
      onProgress: () => {
        // Turn sessions have no progress card in v1 (worker cards come from dispatch).
        return Promise.resolve()
      },
    }
  }

  async function openSession(bot: BotBackendInput['bot'], roomId: string): Promise<BackendSession> {
    const cached = sessions.get(bot.id)
    if (cached !== undefined) return cached.session
    const backend = deps.backendFor(bot)
    if (backend === undefined) throw new BotRoomsError('BackendUnavailable', `no backend for agent kind '${bot.agent.kind}'`)
    const input: BotBackendInput = { bot, cwd: bot.workingDirs[0] ?? deps.roomDefaultWorkingDir(roomId) }
    const delays = LIMITS.backendOpenRetryDelaysMs
    let attempt = 0
    for (;;) {
      try {
        const session = await backend.open(input, sinkFor(bot.id))
        sessions.set(bot.id, { session })
        log('backend.open', { botId: bot.id, kind: bot.agent.kind })
        return session
      } catch (error) {
        const retryable = error instanceof BackendOpenError && error.retryable
        if (!retryable || attempt >= delays.length) {
          log('backend.failed', { botId: bot.id, attempt, reason: String(error) })
          throw error
        }
        await sleep(delays[attempt] ?? delays[delays.length - 1] ?? 0)
        attempt += 1
      }
    }
  }

  /* ------------------------------------------------------------------ scheduler */

  async function markDelivered(turn: Turn): Promise<void> {
    const at = now()
    await withStorageRetry(() => table.update(turnKey(turn.operationId), (record) => ({
      ...record, state: 'delivered', attempts: record.attempts + 1, lastAttemptAt: at, updatedAt: at,
    })), retry)
    releasePending(1)
    notify(turn.operationId, 'delivered')
    log('turn.delivered', { operationId: turn.operationId, botId: turn.botId })
  }

  async function deliver(turn: Turn): Promise<void> {
    const bot = deps.bots.get(turn.botId)
    if (bot === undefined) {
      await settle(turn.operationId, { kind: 'failed', reason: 'bot removed' })
      return
    }
    let session: BackendSession
    try {
      session = await openSession(bot, turn.roomId)
    } catch (error) {
      // F3 / F4: open failed after retries → the turn never ran; a human may retry it.
      await settle(turn.operationId, { kind: 'failed', reason: `backend open failed: ${String(error)}` })
      await deps.enqueueSystem(turn.roomId, {
        type: 'turn-finished', roomId: turn.roomId, turnOpId: turn.operationId, error: `backend open failed: ${String(error)}`, state: 'failed',
      })
      return
    }
    await markDelivered(turn)
    const controller = new AbortController()
    runtime.set(turn.operationId, { controller, deliveredAt: now(), pausedMs: 0, pausedSince: undefined, timer: undefined })
    const record = recordOf(turn.operationId)
    if (record !== undefined) startTimer(turn.operationId, record)
    let settlement: TurnSettlement
    try {
      const result = await session.deliver(input(turn), controller.signal)
      settlement = { kind: 'done', text: cutTailAtCodeUnits(result.text) }
    } catch (error) {
      if (error instanceof TurnCancelled || controller.signal.aborted) {
        settlement = { kind: 'cancelled', reason: error instanceof TurnCancelled ? error.cause : String(controller.signal.reason) }
      } else if (error instanceof TurnFailed) {
        settlement = { kind: 'failed', reason: error.reason }
      } else {
        settlement = { kind: 'failed', reason: String(error) }
      }
    }
    const state = runtime.get(turn.operationId)
    runtime.delete(turn.operationId)
    if (state?.timer !== undefined) clearTimeout(state.timer)
    // An aborted turn of a disposing plugin has no executor to report to any more.
    if (disposed) return
    log(`turn.${settlement.kind}`, { operationId: turn.operationId, botId: turn.botId, ...(settlement.kind === 'done' ? {} : { reason: settlement.reason }) })
    // The executor settles, appends the reply and continues the chain (4.1 "回合结束续链").
    await deps.enqueueSystem(turn.roomId, {
      type: 'turn-finished', roomId: turn.roomId, turnOpId: turn.operationId,
      ...(settlement.kind === 'done' ? { output: settlement.text } : { error: settlement.reason, state: settlement.kind }),
    })
  }

  function pump(botId: string): void {
    if (slots.has(botId)) return
    const queue = fifo.get(botId)
    if (queue === undefined) return
    while (queue.length > 0) {
      const turn = queue.shift()
      if (turn === undefined) return
      const record = recordOf(turn.operationId)
      // Second-dequeue protection (F17): a replayed or already finished turn is dropped, not re-delivered.
      if (record === undefined || record.state !== 'reserved') continue
      slots.set(botId, turn.operationId)
      void deliver(toTurn(record)).catch((error: unknown) => {
        if (disposed) return
        console.error(`bot-rooms.turns: delivery of ${turn.operationId} crashed: ${String(error)}`)
        void settle(turn.operationId, { kind: 'failed', reason: String(error) })
          .catch((nested: unknown) => { console.error(`bot-rooms.turns: settle failed: ${String(nested)}`) })
      })
      return
    }
  }

  /* ------------------------------------------------------------------ Facade */

  async function settle(operationId: string, settlement: TurnSettlement): Promise<void> {
    const record = recordOf(operationId)
    if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
    if (TERMINAL.includes(record.state)) return
    const state = runtime.get(operationId)
    const at = now()
    const paused = state === undefined ? 0 : state.pausedMs + (state.pausedSince === undefined ? 0 : at - state.pausedSince)
    const runningMs = record.runningMs + (state === undefined ? 0 : Math.max(0, at - state.deliveredAt - paused))
    if (state?.timer !== undefined) clearTimeout(state.timer)
    runtime.delete(operationId)
    const reason = settlement.kind === 'done' ? undefined : settlement.reason
    await withStorageRetry(() => table.update(turnKey(operationId), (current) => ({
      ...current,
      state: settlement.kind,
      runningMs,
      updatedAt: at,
      ...(reason === undefined ? {} : { error: reason }),
      // Only a finished reply is judged for hand-off (I5); any other end closes the question.
      handoffEvaluated: settlement.kind === 'done' ? current.handoffEvaluated : true,
    })), retry)
    // F9 / I19: pending approvals of a finished turn are settled `cancelled`, never left hanging.
    for (const [callId, entry] of [...resolvers]) {
      if (entry.turnOpId !== operationId) continue
      resolvers.delete(callId)
      entry.resolve('cancelled')
    }
    if (slots.get(record.botId) === operationId) slots.delete(record.botId)
    notify(operationId, settlement.kind)
    pump(record.botId)
  }

  const module: TurnsModule = {
    snapshotOf,
    recordOf,
    pendingCount: () => pending,
    slotOf: (botId) => slots.get(botId),
    hasPending: (botId) => slots.has(botId) || (fifo.get(botId)?.length ?? 0) > 0,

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
            runningMs: 0, handoffEvaluated: trigger.kind === 'handoff_result', handedTo: [], depth: turnDepth(trigger), createdAt: at, updatedAt: at,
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
        let queue = fifo.get(turn.botId)
        if (queue === undefined) {
          queue = []
          fifo.set(turn.botId, queue)
        }
        queue.push(turn)
      }
      for (const botId of new Set(turns.map((turn) => turn.botId))) pump(botId)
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

    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    acquireSlot(botId) {
      if (slots.has(botId)) return false
      slots.set(botId, '')
      return true
    },

    async retry(operationId) {
      const record = recordOf(operationId)
      if (record === undefined) throw new BotRoomsError('TurnNotFound', operationId)
      if (record.state === 'done' || !TERMINAL.includes(record.state)) throw new BotRoomsError('InternalError', `${operationId} is ${record.state}`)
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
      const state = runtime.get(operationId)
      if (state !== undefined) {
        // The adapter rejects with TurnCancelled; deliver() reports `turn-finished` with the cause.
        state.controller.abort('cancelled by user')
        return
      }
      if (record.state === 'reserved') {
        releasePending(1)
        await settle(operationId, { kind: 'cancelled', reason: 'cancelled by user' })
      }
    },

    get: (operationId) => {
      const record = recordOf(operationId)
      return record === undefined ? undefined : toTurn(record)
    },
    list: (roomId) => table.list().filter((record) => roomId === undefined || record.roomId === roomId).map(toTurn),

    async recover() {
      pending = 0
      const records = table.list()
      const reserved: Turn[] = []
      for (const record of records) {
        if (record.state === 'reserved' && record.attempts < LIMITS.turnAttemptsMax) {
          pending += 1
          reserved.push(toTurn(record))
        }
      }
      if (reserved.length > 0) {
        log('turn.replay', { count: reserved.length })
        await module.pushFifo(reserved)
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
      for (const [, state] of runtime) {
        state.controller.abort('plugin disposed')
        if (state.timer !== undefined) clearTimeout(state.timer)
      }
      runtime.clear()
      for (const [callId, entry] of [...resolvers]) {
        resolvers.delete(callId)
        entry.resolve('cancelled')
      }
      for (const [, cached] of sessions) await cached.session.cancel('plugin disposed').catch(() => undefined)
      sessions.clear()
    },
  }

  return module
}
