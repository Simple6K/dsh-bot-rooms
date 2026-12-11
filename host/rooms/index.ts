/**
 * host/rooms (design 3.4 `RoomsFacade` / `RoomScheduler`, 4.1 write path, I1, I10, I17, I18, I21):
 * table `rooms`, the per-room executor (user queue < 64 → RoomQueueFull, system queue < 16 → the
 * caller waits), the RoomIndex (host memory, design 4.3) and the post command's steps 1 → 1.5 →
 * 2 → 3 → 4. Leaves are reached through `bind()` after construction (turns needs `enqueueSystem`
 * first), and they only ever come back through `enqueue`.
 */
import { BotRoomsError, type ErrorCode } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { ReplyMode } from '../../shared/protocol/enums.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import { askText, audience, operationIdFor, type MemberInfo, type Post, type Room, type Turn, type TurnTrigger } from '../../shared/domain/index.ts'
import type { BotsFacade, HandoffFacade, PostResult, RoomSummary, RoomsFacade, TurnsFacade } from '../facade.ts'
import { approvalCard, type ApprovalModule } from '../approval/index.ts'
import type { ItemsModule } from '../items/index.ts'
import type { PostsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { toRoom, type RoomRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface RoomServices {
  readonly turns: TurnsFacade & { readonly snapshotOf: (roomId: string, botId: string) => string }
  readonly handoff: Pick<HandoffFacade, 'plan' | 'commit'>
  readonly items: Pick<ItemsModule, 'owe' | 'recordOf' | 'questionsOf' | 'answer' | 'append' | 'wakeInfo'>
  readonly approval: ApprovalModule
  /** `handoff-result`: the target bot of a peer mail. */
  readonly mailTarget: (mailId: string) => string | undefined
}

export interface RoomsDeps {
  readonly storage: Pick<Storage, 'rooms' | 'posts'>
  readonly bots: Pick<BotsFacade, 'get' | 'list'>
  readonly posts: PostsFacade
  readonly now?: (() => number) | undefined
  readonly retry?: RetryOptions | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface RoomsModule extends RoomsFacade {
  bind(services: RoomServices): void
  /** `posts.onWrite`: refresh the RoomIndex of the room a post landed in. */
  postWritten(roomId: string): void
  /** 5.3: rebuild the RoomIndex, repair I10, re-post `handoff-eval` for done-but-unevaluated turns (F34). */
  recover(): Promise<void>
  dispose(): Promise<void>
}

interface Entry {
  readonly cmd: RoomCommand
  readonly run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

interface Executor {
  readonly user: Entry[]
  readonly system: Entry[]
  busy: boolean
}

const AUDIENCE_CODE: Record<'unavailable' | 'ambiguous' | 'notMember', ErrorCode> = {
  unavailable: 'MentionInvalid',
  ambiguous: 'MentionAmbiguous',
  notMember: 'NotMember',
}

export function createRooms(deps: RoomsDeps): RoomsModule {
  const table = deps.storage.rooms
  const now = deps.now ?? (() => Date.now())
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const log = deps.log ?? (() => undefined)
  const executors = new Map<string, Executor>()
  const index = new Map<string, RoomSummary>()
  const lastRead = new Map<string, number>()
  const listeners = new Set<(summary: RoomSummary) => void>()
  /** Bot reply posts by turn: `handoff.plan` reads the reply text of a finished turn. */
  const replyOf = new Map<string, string>()
  let viewing: string | undefined
  let services: RoomServices | undefined
  let disposed = false

  const services_ = (): RoomServices => {
    if (services === undefined) throw new BotRoomsError('InternalError', 'rooms.bind() was not called')
    return services
  }

  const toRoom_ = (record: RoomRecord): Room => toRoom(record)
  const requireRoom = (roomId: string): RoomRecord => {
    const record = table.get(roomId)
    if (record === undefined) throw new BotRoomsError('RoomNotFound', roomId)
    return record
  }
  const membersOf = (room: Room): MemberInfo[] =>
    room.memberIds.flatMap((botId) => {
      const bot = deps.bots.get(botId)
      return bot === undefined ? [] : [{ id: bot.id, name: bot.name, paused: bot.paused }]
    })

  /* ------------------------------------------------------------------ RoomIndex (4.3) */

  function summaryOf(room: Room): RoomSummary {
    const posts = deps.storage.posts.all(room.id)
    const lastSeq = posts.at(-1)?.seq ?? 0
    const read = lastRead.get(room.id) ?? 0
    return {
      id: room.id, name: room.name, memberCount: room.memberIds.length, replyMode: room.replyMode,
      designatedBotId: room.designatedBotId, defaultWorkingDir: room.defaultWorkingDir,
      unread: Math.max(0, lastSeq - read), postCount: posts.length, lastSeq, lastAt: posts.at(-1)?.createdAt,
    }
  }

  const publish = (roomId: string): void => {
    const record = table.get(roomId)
    if (record === undefined) return
    const summary = summaryOf(toRoom_(record))
    index.set(roomId, summary)
    for (const listener of [...listeners]) {
      try {
        listener(summary)
      } catch (error) {
        console.error(`bot-rooms.rooms: summary listener failed: ${String(error)}`)
      }
    }
  }

  /** Every persisted post write (posts.onWrite) refreshes the summary; the viewing room's unread stays at zero. */
  const postWritten = (roomId: string): void => {
    if (roomId === viewing) lastRead.set(roomId, deps.storage.posts.lastSeq(roomId))
    publish(roomId)
  }

  /* ------------------------------------------------------------------ executor (I18) */

  function executorOf(roomId: string): Executor {
    let executor = executors.get(roomId)
    if (executor === undefined) {
      executor = { user: [], system: [], busy: false }
      executors.set(roomId, executor)
    }
    return executor
  }

  async function drain(roomId: string): Promise<void> {
    const executor = executorOf(roomId)
    if (executor.busy) return
    executor.busy = true
    try {
      for (;;) {
        // System commands (scheduler, sink, startup) go before user commands (design 4.4).
        const entry = executor.system.shift() ?? executor.user.shift()
        if (entry === undefined) return
        try {
          entry.resolve(await entry.run())
        } catch (error) {
          entry.reject(error)
        }
      }
    } finally {
      executor.busy = false
    }
  }

  const enqueue = (cmd: RoomCommand, kind: 'user' | 'system'): Promise<unknown> => {
    const executor = executorOf(cmd.roomId)
    if (disposed) return Promise.reject(new BotRoomsError('InternalError', 'plugin disposed'))
    if (kind === 'user' && executor.user.length >= LIMITS.roomUserQueueMax) {
      return Promise.reject(new BotRoomsError('RoomQueueFull', `${cmd.roomId}: ${String(executor.user.length)}`))
    }
    return new Promise((resolve, reject) => {
      const entry: Entry = { cmd, run: () => handle(cmd), resolve, reject }
      if (kind === 'system') {
        // A full system queue blocks the caller (backpressure, 4.4); the executor itself never waits here.
        const wait = (): void => {
          if (executor.system.length >= LIMITS.roomSystemQueueMax) {
            setTimeout(wait, 25)
            return
          }
          executor.system.push(entry)
          void drain(cmd.roomId)
        }
        wait()
      } else {
        executor.user.push(entry)
        void drain(cmd.roomId)
      }
    })
  }

  /* ------------------------------------------------------------------ command handlers */

  async function appendSystem(roomId: string, text: string): Promise<Post> {
    return deps.posts.append(roomId, { id: newId('p'), roomId, author: { kind: 'system' }, kind: 'system', text, createdAt: now(), commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined })
  }

  async function handle(cmd: RoomCommand): Promise<unknown> {
    switch (cmd.type) {
      case 'post':
        return postCommand(cmd)
      case 'system-post':
        return (await appendSystem(cmd.roomId, cmd.text)).id
      case 'turn-finished':
        return turnFinished(cmd)
      case 'handoff-eval':
        return handoffEval(cmd.turnOpId)
      case 'handoff-result': {
        const svc = services_()
        const botId = svc.mailTarget(cmd.mailId)
        if (botId === undefined) throw new BotRoomsError('InternalError', `handoff-result mail ${cmd.mailId} not found`)
        await svc.turns.pushFifo(await reserveFresh({ kind: 'handoff_result', roomId: cmd.roomId, mailId: cmd.mailId }, [botId]))
        return undefined
      }
      case 'wake':
        return wake(cmd)
      case 'card-patch':
        await deps.posts.mutateCard(cmd.postId, cmd.patch)
        return undefined
      case 'approval-requested': {
        const post = await deps.posts.append(cmd.roomId, {
          id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: cmd.botId, name: deps.bots.get(cmd.botId)?.name ?? cmd.botId },
          kind: 'card', text: cmd.request.reason ?? cmd.request.toolName, createdAt: now(), commandId: undefined,
          card: approvalCard(cmd.callId, cmd.request.toolName, cmd.request.reason) as Post['card'], itemId: undefined, dispatchId: undefined, turnOpId: cmd.turnOpId,
        })
        services_().approval.record(cmd.callId, { callId: cmd.callId, turnOpId: cmd.turnOpId, postId: post.id, botId: cmd.botId })
        services_().approval.annotate(cmd.callId, { roomId: cmd.roomId, toolName: cmd.request.toolName })
        return post.id
      }
      case 'approval-resolved': {
        const meta = services_().approval.take(cmd.callId)
        await services_().turns.resolveApproval(cmd.callId, cmd.outcome)
        const patch = cmd.outcome === 'allowed-once'
          ? { state: 'allowed' as const, decision: 'allow' as const }
          : cmd.outcome === 'rejected' ? { state: 'rejected' as const, decision: 'reject' as const } : { state: cmd.outcome }
        await deps.posts.mutateCard(meta.postId, patch)
        return undefined
      }
      case 'item-ask': {
        const items = services_().items
        const record = items.recordOf(cmd.itemId)
        if (record === undefined) throw new BotRoomsError('ItemNotFound', cmd.itemId)
        const questions = items.questionsOf(cmd.itemId) ?? cmd.questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended }))
        const post = await deps.posts.append(cmd.roomId, {
          id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: record.ownerId, name: record.ownerName },
          kind: 'card', text: askText(record.title, questions), createdAt: now(), commandId: undefined,
          card: { type: 'question', state: 'open', title: record.title, questions: questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended })) },
          itemId: cmd.itemId, dispatchId: undefined, turnOpId: undefined,
        })
        return post.id
      }
      case 'worker-card': {
        const post = await deps.posts.append(cmd.roomId, {
          id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: cmd.botId, name: deps.bots.get(cmd.botId)?.name ?? cmd.botId },
          kind: 'card', text: cmd.task, createdAt: now(), commandId: undefined,
          card: { type: 'worker', state: 'running', task: cmd.task, branch: cmd.branch }, itemId: undefined, dispatchId: cmd.dispatchId, turnOpId: undefined,
        })
        return post.id
      }
      case 'item-answer': {
        const items = services_().items
        const actor = { kind: 'human' as const }
        await items.answer(cmd.itemId, cmd.answers, actor)
        const record = items.recordOf(cmd.itemId)
        if (record?.questionPostId !== undefined) await deps.posts.mutateCard(record.questionPostId, { state: 'answered', answer: [...cmd.answers] })
        await items.append(cmd.itemId, { kind: 'commented', data: { answers: cmd.answers }, mail: true }, actor)
        return undefined
      }
    }
  }

  /** Steps 1 → 1.5 → 2 → 3 → 4 of design 4.1 (ADR-6): nothing lands before step 2. */
  async function postCommand(cmd: Extract<RoomCommand, { type: 'post' }>): Promise<PostResult> {
    const room = toRoom_(requireRoom(cmd.roomId))
    if (cmd.text.length > LIMITS.postTextMax) throw new BotRoomsError('TextTooLong', `${cmd.text.length} > ${LIMITS.postTextMax}`)
    const members = membersOf(room)
    // 1. audience (same function as the client hint, 3.4 table).
    const resolved = audience(cmd.text, room, members)
    if (resolved.kind === 'invalid') throw new BotRoomsError(AUDIENCE_CODE[resolved.reason], `@ at ${String(resolved.at)}`)
    const turns = services_().turns
    // 1.5. snapshots before the post exists, then the atomic global reservation (I17).
    const snapshots = new Map<string, string>()
    for (const botId of resolved.botIds) snapshots.set(botId, turns.snapshotOf(room.id, botId))
    if (!turns.addPending(resolved.botIds.length)) {
      throw new BotRoomsError('GlobalTurnQueueFull', `${String(resolved.botIds.length)} audience`)
    }
    // 2. the post lands.
    let post: Post
    try {
      post = await deps.posts.append(room.id, {
        id: newId('p'), roomId: room.id, author: { kind: 'human' }, kind: 'message', text: cmd.text, createdAt: now(),
        commandId: cmd.commandId, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined,
      })
    } catch (error) {
      turns.releasePending(resolved.botIds.length)
      throw error
    }
    // 3. one reserve for the whole audience (preReserved: no second add, I17).
    let reserved: Awaited<ReturnType<TurnsFacade['reserve']>>
    try {
      reserved = await turns.reserve({ kind: 'post', roomId: room.id, postId: post.id }, resolved.botIds, snapshots, { preReserved: true })
    } catch (error) {
      turns.releasePending(resolved.botIds.length)
      if (resolved.botIds.length > 0) {
        await appendSystem(room.id, '未唤醒任何成员，请重新 @')
      }
      log('ui.reject', { reason: 'reserve-failed', error: String(error) })
      throw error instanceof BotRoomsError ? error : new BotRoomsError('InternalError', String(error))
    }
    // 4. delivery is the scheduler's; the reservation becomes the FIFO slot.
    await turns.pushFifo(reserved)
    log('post.accepted', { postId: post.id, audience: resolved.botIds })
    return {
      post,
      audience: resolved.botIds,
      paused: resolved.pausedRemoved,
      turns: reserved.map((turn) => ({ operationId: turn.operationId, botId: turn.botId })),
    }
  }

  /**
   * F9 / I19: `turns.settle` resolved the turn's approval resolvers `cancelled`; their cards and
   * the approval wait table follow here, inline (the executor never awaits its own queue, I18).
   */
  async function cancelApprovalCardsOf(turnOpId: string): Promise<void> {
    const svc = services_()
    for (const meta of svc.approval.pending().filter((entry) => entry.turnOpId === turnOpId)) {
      svc.approval.take(meta.callId)
      await deps.posts.mutateCard(meta.postId, { state: 'cancelled' })
    }
  }

  /** 4.1 续链: settle → append the reply → handoff-eval inline (I18: no enqueue to self). */
  async function turnFinished(cmd: Extract<RoomCommand, { type: 'turn-finished' }>): Promise<void> {
    const svc = services_()
    const turn = svc.turns.get(cmd.turnOpId)
    if (turn === undefined) throw new BotRoomsError('TurnNotFound', cmd.turnOpId)
    const name = deps.bots.get(turn.botId)?.name ?? turn.botId
    if (cmd.output !== undefined) {
      await svc.turns.settle(cmd.turnOpId, { kind: 'done', text: cmd.output })
      await cancelApprovalCardsOf(cmd.turnOpId)
      const reply = await deps.posts.append(cmd.roomId, {
        id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: turn.botId, name }, kind: 'message', text: cmd.output,
        createdAt: now(), commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: cmd.turnOpId,
      })
      replyOf.set(cmd.turnOpId, reply.id)
      try {
        await handoffEval(cmd.turnOpId)
      } catch (error) {
        console.error(`bot-rooms.rooms: handoff-eval after ${cmd.turnOpId} failed: ${String(error)}`)
      }
      return
    }
    const reason = cmd.error ?? 'unknown failure'
    const cancelled = cmd.state === 'cancelled' || cmd.state === undefined && (reason === 'timeout' || reason === 'cancelled by user' || reason === 'plugin disposed')
    await svc.turns.settle(cmd.turnOpId, cancelled ? { kind: 'cancelled', reason } : { kind: 'failed', reason })
    await cancelApprovalCardsOf(cmd.turnOpId)
    await appendSystem(cmd.roomId, cancelled ? `${name} 的回合已取消（${reason}）` : `${name} 回合失败：${reason}`)
  }

  /** handoff-eval: inline continuation, startup scan and the browser retry share this body (I5, F31, F34). */
  async function handoffEval(turnOpId: string): Promise<void> {
    const svc = services_()
    const turn = svc.turns.get(turnOpId)
    if (turn === undefined) throw new BotRoomsError('TurnNotFound', turnOpId)
    if (turn.state !== 'done' || turn.handoffEvaluated) return
    const replyId = replyOf.get(turnOpId)
    const reply = replyId === undefined ? undefined : deps.posts.get(replyId)
    if (reply === undefined) throw new BotRoomsError('InternalError', `reply post of ${turnOpId} not found`)
    const plan = await svc.handoff.plan(reply, turn)
    if (plan.targets.length === 0) {
      await svc.handoff.commit(turnOpId, [])
      return
    }
    const reserved: Turn[] = []
    try {
      // One reserve per target (I3 ids); an existing target turn is left to F17 / the FIFO.
      for (const mail of plan.mails) {
        reserved.push(...await reserveFresh({ kind: 'handoff', roomId: turn.roomId, mailId: mail.mailId, fromPostId: reply.id }, [mail.toBotId]))
      }
    } catch (error) {
      // F31: nobody is committed; the retry button (or the startup scan) re-posts this command.
      await appendSystem(turn.roomId, `交接未完成（${String(error)}），可点「重试交接」`)
      log('handoff.incomplete', { turnOpId, error: String(error) })
      throw error
    }
    // Mails first (commit), then delivery: the target's turn body reads the mail facts (4.1 step 4).
    await svc.handoff.commit(turnOpId, plan.targets.map((target) => target.botId))
    await svc.turns.pushFifo(reserved)
    const names = plan.targets.map((target) => deps.bots.get(target.botId)?.name ?? target.botId)
    await appendSystem(turn.roomId, `已交接给 ${names.join('、')}`)
  }

  /**
   * Reserves only the turns that do not exist yet; the caller pushes them when its own writes are
   * complete. An existing turn (a replayed handoff-eval, F35) is already in a FIFO or settled by F17
   * and is never counted twice (I17).
   */
  async function reserveFresh(trigger: TurnTrigger, botIds: readonly string[]): Promise<readonly Turn[]> {
    const svc = services_()
    const fresh = botIds.filter((botId) => svc.turns.get(operationIdFor(trigger, botId)) === undefined)
    if (fresh.length === 0) return []
    return svc.turns.reserve(trigger, fresh)
  }

  /** Items pump → wake the owner (F26 / F32). */
  async function wake(cmd: Extract<RoomCommand, { type: 'wake' }>): Promise<void> {
    const svc = services_()
    const item = svc.items.recordOf(cmd.itemId)
    if (item === undefined) throw new BotRoomsError('ItemNotFound', cmd.itemId)
    const previous = item.events.find((event) => event.id === cmd.eventId)?.mail
    const reOwe = async (failed: boolean): Promise<void> => {
      if (failed) {
        await svc.items.owe(cmd.itemId, cmd.eventId, 'failed')
        await appendSystem(cmd.roomId, `工单 #${String(item.number)} 的 owner 已不在房间，事件未唤醒`)
        return
      }
      const attempts = (previous?.attempts ?? 0) + 1
      if (attempts >= LIMITS.mailRetryMax) {
        await svc.items.owe(cmd.itemId, cmd.eventId, 'failed')
        return
      }
      const delay = LIMITS.mailBackoffMs[Math.min(attempts - 1, LIMITS.mailBackoffMs.length - 1)] ?? LIMITS.mailBackoffMs[0] ?? 30_000
      await svc.items.owe(cmd.itemId, cmd.eventId, { attempts, nextAt: now() + delay })
    }
    try {
      await svc.turns.pushFifo(await reserveFresh({ kind: 'wake', roomId: cmd.roomId, eventId: cmd.eventId }, [cmd.botId]))
    } catch (error) {
      if (!(error instanceof BotRoomsError)) throw error
      if (error.code === 'GlobalTurnQueueFull') await reOwe(false)
      else if (error.code === 'NotMember') await reOwe(true)
      else throw error
    }
  }

  /* ------------------------------------------------------------------ Facade */

  const module: RoomsModule = {
    bind(services__) {
      services = services__
    },
    postWritten,

    get: (roomId) => {
      const record = table.get(roomId)
      return record === undefined ? undefined : toRoom_(record)
    },
    list: () => table.list().map(toRoom_),

    async create(input) {
      const name = input.name.trim()
      if (table.list().some((record) => record.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new BotRoomsError('RoomNameTaken', name)
      if (table.size >= LIMITS.roomsMax) throw new BotRoomsError('TooManyRooms', `${table.size} >= ${LIMITS.roomsMax}`)
      const memberIds = [...new Set(input.memberIds)]
      if (memberIds.length > LIMITS.membersPerRoomMax) throw new BotRoomsError('RoomFull', `${memberIds.length} > ${LIMITS.membersPerRoomMax}`)
      for (const botId of memberIds) {
        if (deps.bots.get(botId) === undefined) throw new BotRoomsError('BotNotFound', botId)
      }
      const designatedBotId = input.replyMode === 'bot' ? input.designatedBotId : undefined
      if (input.replyMode === 'bot' && (designatedBotId === undefined || !memberIds.includes(designatedBotId))) {
        throw new BotRoomsError('NotMember', 'reply mode "bot" needs a designated member')
      }
      if (input.defaultWorkingDir !== undefined && !input.defaultWorkingDir.startsWith('/')) {
        throw new BotRoomsError('invalidRequest', 'defaultWorkingDir must be absolute')
      }
      const id = newId('room')
      const record: RoomRecord = {
        id, name, memberIds, replyMode: input.replyMode, designatedBotId,
        ...(input.defaultWorkingDir === undefined ? {} : { defaultWorkingDir: input.defaultWorkingDir }),
      }
      await withStorageRetry(() => table.create(id, record), retry)
      publish(id)
      return toRoom_(record)
    },

    post: (cmd) => enqueue({ type: 'post', commandId: cmd.commandId, roomId: cmd.roomId, authorId: cmd.authorId, text: cmd.text }, 'user') as Promise<PostResult>,

    markRead(roomId) {
      requireRoom(roomId)
      viewing = roomId
      lastRead.set(roomId, deps.storage.posts.lastSeq(roomId))
      publish(roomId)
    },

    async addMember(roomId, botId) {
      const record = requireRoom(roomId)
      if (deps.bots.get(botId) === undefined) throw new BotRoomsError('BotNotFound', botId)
      if (record.memberIds.includes(botId)) throw new BotRoomsError('NotMember', `${botId} is already a member`)
      if (record.memberIds.length >= LIMITS.membersPerRoomMax) throw new BotRoomsError('RoomFull', roomId)
      await withStorageRetry(() => table.update(roomId, (current) => ({ ...current, memberIds: [...current.memberIds, botId] })), retry)
      publish(roomId)
    },

    async removeMember(roomId, botId) {
      const record = requireRoom(roomId)
      if (!record.memberIds.includes(botId)) throw new BotRoomsError('NotMember', `${botId} is not a member of ${roomId}`)
      // Decision 11 / I10: removing the designated member degrades the mode in the same command.
      const degraded = record.replyMode === 'bot' && record.designatedBotId === botId
      await withStorageRetry(() => table.update(roomId, (current) => ({
        ...current,
        memberIds: current.memberIds.filter((id) => id !== botId),
        ...(degraded ? { replyMode: 'mentions' as ReplyMode, designatedBotId: undefined } : {}),
      })), retry)
      if (degraded) {
        const name = deps.bots.get(botId)?.name ?? botId
        await appendSystem(roomId, `${name} 已不在房间，回复模式改为仅回应 @`)
        log('room.replyModeDegraded', { roomId, botId })
      }
      publish(roomId)
      return { degraded }
    },

    async setReplyMode(roomId, mode, designatedBotId) {
      const record = requireRoom(roomId)
      if (mode === 'bot' && (designatedBotId === undefined || !record.memberIds.includes(designatedBotId))) {
        throw new BotRoomsError('NotMember', 'reply mode "bot" needs a designated member')
      }
      await withStorageRetry(() => table.update(roomId, (current) => ({
        ...current, replyMode: mode, designatedBotId: mode === 'bot' ? designatedBotId : undefined,
      })), retry)
      publish(roomId)
    },

    async setDefaultWorkingDir(roomId, path) {
      requireRoom(roomId)
      if (path !== undefined && !path.startsWith('/')) throw new BotRoomsError('invalidRequest', 'defaultWorkingDir must be absolute')
      // I21: only the rooms table is written; no member's workingDirs change.
      await withStorageRetry(() => table.update(roomId, (current) => ({ ...current, defaultWorkingDir: path })), retry)
      log('room.defaultWorkingDir.set', { roomId, set: path !== undefined })
      publish(roomId)
    },

    summaries: () => [...index.values()],

    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    enqueue,

    async recover() {
      for (const record of table.list()) {
        // I10 crash repair: the designated member vanished between the two writes.
        if (record.replyMode === 'bot' && (record.designatedBotId === undefined || !record.memberIds.includes(record.designatedBotId))) {
          await withStorageRetry(() => table.update(record.id, (current) => ({ ...current, replyMode: 'mentions', designatedBotId: undefined })), retry)
        }
        index.set(record.id, summaryOf(toRoom_(requireRoom(record.id))))
        for (const post of deps.storage.posts.all(record.id)) {
          if (post.turnOpId !== undefined) replyOf.set(post.turnOpId, post.id)
        }
      }
      for (const turn of services_().turns.list()) {
        if (turn.state === 'done' && !turn.handoffEvaluated) {
          void enqueue({ type: 'handoff-eval', roomId: turn.roomId, turnOpId: turn.operationId }, 'system')
            .catch((error: unknown) => { if (!disposed) console.error(`bot-rooms.rooms: startup handoff-eval ${turn.operationId} failed: ${String(error)}`) })
        }
      }
    },

    async dispose() {
      disposed = true
      for (const executor of executors.values()) {
        for (const entry of [...executor.system, ...executor.user]) entry.reject(new BotRoomsError('InternalError', 'plugin disposed'))
        executor.system.length = 0
        executor.user.length = 0
      }
    },
  }

  return module
}
