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
import { MemberPermissionSchema } from '../../shared/protocol/permission.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import { askText, audience, boundItemOf, cutTailAtCodeUnits, isOwnMessage, isQuotable, isQuotableNotice, operationIdFor, receiptDetailOf, receiptOutcomeOf, replyRefOf, turnEndNoticeOf, workerReceiptPost, type MemberInfo, type Post, type Receipt, type ReceiptEnd, type ReceiptOutcome, type ReplyRef, type Room, type SystemNotice, type Turn, type TurnTrigger } from '../../shared/domain/index.ts'
import type { BotsFacade, HandoffFacade, HandoffPlan, PostResult, RoomSummary, RoomsFacade, TurnsFacade } from '../facade.ts'
import { approvalCard, type ApprovalModule } from '../approval/index.ts'
import type { DispatchModule } from '../dispatch/index.ts'
import { bindingReadsOf, linkHandoffs } from '../items/binding.ts'
import { answerNote, type ItemsModule } from '../items/index.ts'
import { resultMailId, type HandoffModule, type MailFacts } from '../handoff/index.ts'
import type { PostsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { toRoom, type MemberPermissionRecord, type RoomRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'
import type { TurnsModule } from '../turns/index.ts'

export interface RoomServices {
  readonly turns: TurnsFacade & Pick<TurnsModule, 'snapshotOf' | 'resolveQuestion' | 'cancelRoom' | 'purgeOrphans' | 'forgetRoom' | 'forgetSession' | 'retryRefused'>
  readonly handoff: Pick<HandoffFacade, 'factsOf' | 'plan' | 'commit'> & Pick<HandoffModule, 'purgeOrphans' | 'infoOf'>
  readonly items: Pick<ItemsModule, 'get' | 'list' | 'link' | 'autoCreate' | 'syncTurn' | 'reconcileHandoffClosure' | 'itemIdOfEvent' | 'placeholdersFor' | 'ensureHandoffItem' | 'reclaimPlaceholders' | 'summarize' | 'owe' | 'recordOf' | 'questionsOf' | 'answer' | 'append' | 'wakeInfo' | 'purgeOrphans'>
  readonly approval: ApprovalModule
  /** `handoff-result`: the target bot of a peer mail. */
  readonly mailTarget: (mailId: string) => string | undefined
  /** A worker's approval card (`approval-requested` with `dispatchId`): its resolver lives in `host/dispatch`; `get` reads a settled dispatch's reason for its receipt post (design 009). */
  readonly dispatch: Pick<DispatchModule, 'resolveApproval' | 'cancelRoom' | 'purgeOrphans' | 'list' | 'get'>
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
  /**
   * Design 002 D-20: a removed bot's name, remembered only for the rooms whose `delivered` turn can still
   * land a `turn-finished` post. Keyed by (bot, room) like design 003; an entry drops once its turns' notices are written.
   */
  rememberRemovedBot(botId: string, name: string): void
  /** `posts.onWrite`: refresh the RoomIndex of the room a post landed in. */
  postWritten(roomId: string): void
  /** 5.3: rebuild the RoomIndex, repair I10, cancel approval cards no resolver can answer after a restart (design 4.3). */
  recover(): Promise<void>
  /** 5.3, after `turns.recover()`: re-post `handoff-eval` for done-but-unevaluated turns (F34). */
  recoverHandoffs(): Promise<void>
  recoverItemProgress(): Promise<void>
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
  /** System commands waiting for a full system queue to free a slot (bounded by `roomSystemQueueMax`). */
  readonly waiting: Entry[]
  busy: boolean
}

/** A `handoff` turn: the only kind whose failure owes its asker a receipt (design 009 N2). */
type HandoffTurn = Turn & { readonly trigger: Extract<TurnTrigger, { readonly kind: 'handoff' }> }

const AUDIENCE_CODE: Record<'unavailable' | 'ambiguous' | 'notMember', ErrorCode> = {
  unavailable: 'MentionInvalid',
  ambiguous: 'MentionAmbiguous',
  notMember: 'NotMember',
}

/**
 * The room level of the permission rule, as stored: only members with an explicit (non-inherit) setting are kept,
 * so an inheriting member and one that never had a setting read the same. Validated with the wire's schema because
 * the Facade is also called without `host/api` in front of it; anything invalid is `invalidRequest`.
 */
export function memberPermissionOf(permission: unknown): MemberPermissionRecord {
  const parsed = MemberPermissionSchema.safeParse(permission)
  if (!parsed.success) throw new BotRoomsError('invalidRequest', `member permission: ${parsed.error.message}`)
  return parsed.data
}

/**
 * The record after `permission` is stored for `botId`. The key is rebuilt every time (never merged over the
 * previous one) so that the last explicit setting to leave takes the key with it.
 */
function withMemberPermissions(record: RoomRecord, botId: string, permission: MemberPermissionRecord): RoomRecord {
  const { memberPermissions: previous, ...rest } = record
  const next: Record<string, NonNullable<RoomRecord['memberPermissions']>[string]> = { ...(previous ?? {}) }
  if (permission.inherit) delete next[botId]
  else next[botId] = permission
  return Object.keys(next).length === 0 ? rest : { ...rest, memberPermissions: next }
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
  /** S2: open turn question cards by callId (process memory like the approval table; a restart cancels the cards). */
  const questionCards = new Map<string, { readonly postId: string; readonly roomId: string; readonly turnOpId: string }>()
  /**
   * D-20 fix: names of removed bots whose delivered turns will still report `turn-finished` (reserved turns are
   * settled directly by `cancelBot` and post nothing). Keyed by (bot, room) like design 003; host memory only.
   */
  const removedBots = new Map<string, { readonly name: string; readonly turns: Set<string> }>()
  let viewing: string | undefined
  let services: RoomServices | undefined
  let disposed = false

  const services_ = (): RoomServices => {
    if (services === undefined) throw new BotRoomsError('InternalError', 'rooms.bind() was not called')
    return services
  }

  const toRoom_ = (record: RoomRecord): Room => toRoom(record)
  const nameOf = (botId: string): string => deps.bots.get(botId)?.name ?? botId
  /** #31: a name recorded on the mail outranks the bots table; an old row without one falls back to the table, then the id. */
  const mailNameOf = (recorded: string | undefined, botId: string): string => recorded ?? nameOf(botId)
  const botRoomKey = (botId: string, roomId: string): string => `${botId}\u0000${roomId}`
  const dropRemovedBotRoom = (roomId: string): void => {
    for (const key of [...removedBots.keys()]) if (key.endsWith(`\u0000${roomId}`)) removedBots.delete(key)
  }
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
      executor = { user: [], system: [], waiting: [], busy: false }
      executors.set(roomId, executor)
    }
    return executor
  }

  /**
   * A full system queue blocks the caller (backpressure, 4.4) on a bounded waiter list, not on a
   * timer poll: at most `roomSystemQueueMax` waiters (a further one is `RoomQueueFull`, never an
   * unbounded wait), admitted in order as the executor takes entries; `dispose()` rejects the rest.
   */
  const admit = (executor: Executor): void => {
    while (executor.system.length < LIMITS.roomSystemQueueMax && executor.waiting.length > 0) {
      const entry = executor.waiting.shift()
      if (entry !== undefined) executor.system.push(entry)
    }
  }

  async function drain(roomId: string): Promise<void> {
    const executor = executorOf(roomId)
    if (executor.busy) return
    executor.busy = true
    try {
      for (;;) {
        admit(executor)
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
    // Design 002 review B, at the door: a room whose row is gone gets no executor entry at all (R6 of
    // `remove` dropped the last one; a late system command must not leave a new one behind). Same rule
    // as the gate in `handle()`, which still covers a row that goes while the entry waits.
    if (table.get(cmd.roomId) === undefined) {
      if (cmd.type === 'post') return Promise.reject(new BotRoomsError('RoomNotFound', cmd.roomId))
      if (cmd.type !== 'turn-finished') return Promise.resolve(undefined)
    }
    const executor = executorOf(cmd.roomId)
    if (disposed) return Promise.reject(new BotRoomsError('InternalError', 'plugin disposed'))
    if (kind === 'user' && executor.user.length >= LIMITS.roomUserQueueMax) {
      return Promise.reject(new BotRoomsError('RoomQueueFull', `${cmd.roomId}: ${String(executor.user.length)}`))
    }
    if (kind === 'system' && executor.system.length >= LIMITS.roomSystemQueueMax && executor.waiting.length >= LIMITS.roomSystemQueueMax) {
      return Promise.reject(new BotRoomsError('RoomQueueFull', `${cmd.roomId}: ${String(executor.waiting.length)} system waiters`))
    }
    return new Promise((resolve, reject) => {
      const entry: Entry = { cmd, run: () => handle(cmd), resolve, reject }
      if (kind === 'system' && executor.system.length >= LIMITS.roomSystemQueueMax) {
        executor.waiting.push(entry)
        return
      }
      if (kind === 'system') executor.system.push(entry)
      else executor.user.push(entry)
      void drain(cmd.roomId)
    })
  }

  /* ------------------------------------------------------------------ command handlers */

  /**
   * `notice` marks the system posts that offer a retry button (F31); the kind, not the prose, selects it.
   * Design 002 review B: a room whose row is gone never gets another post chunk (D2) — `undefined` then.
   * `dispatchId` is set only by the worker receipt line (design 009 DW5: the client nests it into that dispatch's card).
   */
  async function appendSystem(roomId: string, text: string, notice?: SystemNotice, turnOpId?: string, dispatchId?: string): Promise<Post | undefined> {
    if (table.get(roomId) === undefined) return undefined
    // A turn notice carries its turn so the client and the host can address the bot for a quote.
    return deps.posts.append(roomId, { id: newId('p'), roomId, author: { kind: 'system' }, kind: 'system', text, createdAt: now(), commandId: undefined, card: undefined, itemId: undefined, dispatchId, turnOpId, ...(notice === undefined ? {} : { notice }) })
  }

  async function handle(cmd: RoomCommand): Promise<unknown> {
    // Design 002 review B: the gate reads the room row (not a memory set), so it holds after a restart and
    // from the moment the row is deleted. `post` keeps its contract (RoomNotFound); every other command of
    // a gone room is dropped — except `turn-finished`, whose settle frees the bot's slot (D6).
    const roomGone = table.get(cmd.roomId) === undefined
    if (roomGone && cmd.type !== 'turn-finished') {
      if (cmd.type === 'post') throw new BotRoomsError('RoomNotFound', cmd.roomId)
      return undefined
    }
    switch (cmd.type) {
      case 'post':
        return postCommand(cmd)
      case 'system-post':
        return (await appendSystem(cmd.roomId, cmd.text, cmd.notice))?.id
      case 'turn-finished':
        return turnFinished(cmd)
      case 'handoff-eval':
        return handoffEval(cmd.turnOpId)
      case 'handoff-result': {
        const svc = services_()
        const botId = svc.mailTarget(cmd.mailId)
        if (botId === undefined) throw new BotRoomsError('InternalError', `handoff-result mail ${cmd.mailId} not found`)
        // `DECISIONS.md` O-1: the depth comes from the result mail's source turn (committed before this command), not from a lookup turns makes at reserve time.
        await svc.turns.pushFifo(await reserveFresh({ kind: 'handoff_result', roomId: cmd.roomId, mailId: cmd.mailId }, [botId], sourceDepthOf(cmd.mailId)))
        return undefined
      }
      case 'wake':
        return wake(cmd)
      case 'worker-failed':
        return workerFailed(cmd)
      case 'card-patch':
        await deps.posts.mutateCard(cmd.postId, cmd.patch)
        return undefined
      case 'approval-requested': {
        const svc = services_()
        // I19: one card per call. A repeated request for a call already waiting is a no-op (never a second
        // card nor a `DuplicateApproval` thrown after a card landed, which would leave it unanswerable).
        const standing = svc.approval.pending().find((meta) => meta.callId === cmd.callId)
        if (standing !== undefined) return standing.postId
        // A worker's card is attached to its dispatch (the post's `dispatchId`), a turn's to its turn — never both.
        const dispatchId = cmd.dispatchId
        const post = await deps.posts.append(cmd.roomId, {
          id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: cmd.botId, name: deps.bots.get(cmd.botId)?.name ?? cmd.botId },
          kind: 'card', text: cmd.request.reason ?? cmd.request.toolName, createdAt: now(), commandId: undefined,
          card: approvalCard(cmd.callId, cmd.request.toolName, cmd.request.reason) as Post['card'], itemId: undefined,
          dispatchId, turnOpId: dispatchId === undefined ? cmd.turnOpId : undefined,
        })
        try {
          svc.approval.record(cmd.callId, { callId: cmd.callId, turnOpId: dispatchId === undefined ? cmd.turnOpId : '', postId: post.id, botId: cmd.botId, ...(dispatchId === undefined ? {} : { dispatchId }) })
        } catch (error) {
          // The card exists but cannot be answered: cancel it rather than leave a `pending` orphan.
          await deps.posts.mutateCard(post.id, { state: 'cancelled' }).catch((nested: unknown) => { console.error(`bot-rooms.rooms: cancelling an unrecordable approval card failed: ${String(nested)}`) })
          throw error
        }
        svc.approval.annotate(cmd.callId, { roomId: cmd.roomId, toolName: cmd.request.toolName })
        return post.id
      }
      case 'approval-resolved': {
        const meta = services_().approval.take(cmd.callId)
        // The resolver goes first (the card then follows the decision): a turn's in `host/turns`, a worker's in `host/dispatch`.
        if (cmd.dispatchId === undefined) await services_().turns.resolveApproval(cmd.callId, cmd.outcome)
        else await services_().dispatch.resolveApproval(cmd.callId, cmd.outcome)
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
        // C10: a card write that timed out may still be queued behind a retry that already landed; the open
        // card of this ask is reused instead of writing a second, never-attached one.
        if (record.questionPostId !== undefined && deps.posts.get(record.questionPostId)?.card?.state === 'open') return record.questionPostId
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
        // The mailed event carries the answers as a readable note, so the owner's wake body states them (design 1.5 ask row).
        await items.append(cmd.itemId, { kind: 'commented', data: { answers: [...cmd.answers], note: answerNote(cmd.answers) }, mail: true }, actor)
        return undefined
      }
      case 'question-requested': {
        // S2: a turn question card — authored by the bot like an approval card, attached to the turn, no item.
        const questions = cmd.questions.map((question) => ({
          prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended,
          ...(question.descriptions === undefined ? {} : { descriptions: [...question.descriptions] }), ...(question.header === undefined ? {} : { header: question.header }),
        }))
        const post = await deps.posts.append(cmd.roomId, {
          id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: cmd.botId, name: deps.bots.get(cmd.botId)?.name ?? cmd.botId },
          kind: 'card', text: askText(cmd.title, questions), createdAt: now(), commandId: undefined,
          card: { type: 'question', state: 'open', title: cmd.title, callId: cmd.callId, questions },
          itemId: undefined, dispatchId: undefined, turnOpId: cmd.turnOpId,
        })
        questionCards.set(cmd.callId, { postId: post.id, roomId: cmd.roomId, turnOpId: cmd.turnOpId })
        return post.id
      }
      case 'question-answer': {
        // S2: the resolver goes first (the card then follows the decision), like `approval-resolved`.
        const meta = questionCards.get(cmd.callId)
        if (meta === undefined || meta.postId !== cmd.postId) throw new BotRoomsError('UnknownQuestion', cmd.callId)
        questionCards.delete(cmd.callId)
        await services_().turns.resolveQuestion(cmd.callId, cmd.reject
          ? { kind: 'denied', message: cmd.reason ?? 'the human dismissed the question' }
          : { kind: 'answered', choices: cmd.choices.map((labels) => [...labels]) })
        await deps.posts.mutateCard(cmd.postId, cmd.reject ? { state: 'cancelled' } : { state: 'answered', answer: [...cmd.answers] })
        return undefined
      }
    }
  }

  /**
   * The quote a post carries (`replyToPostId`): a snapshot of a bot post of the same room (a message
   * or a card), or of a turn notice — addressed to the bot whose turn it was —, or a refusal that
   * says which rule it broke. Checked before anything is reserved (step 0 of 4.1).
   */
  const quoteOf = (postId: string | undefined, roomId: string): ReplyRef | undefined => {
    if (postId === undefined) return undefined
    const quoted = deps.posts.get(postId)
    if (quoted === undefined) throw new BotRoomsError('PostNotFound', postId)
    if (quoted.roomId !== roomId) throw new BotRoomsError('invalidRequest', `${postId} is a post of another room`)
    if (isQuotable(quoted)) return replyRefOf(quoted)
    // The human's own earlier message: quoted as data, wakes nobody (the @ in the text still does).
    if (isOwnMessage(quoted)) return replyRefOf(quoted)
    if (isQuotableNotice(quoted)) {
      const turn = services_().turns.get(quoted.turnOpId)
      const bot = turn === undefined ? undefined : deps.bots.get(turn.botId)
      if (bot !== undefined) return replyRefOf(quoted, { id: bot.id, name: bot.name })
    }
    throw new BotRoomsError('invalidRequest', `${postId} is not a message, a card or a turn notice`)
  }

  /** Steps 1 → 1.5 → 2 → 2.5 → 3 → 4 of design 4.1 (ADR-6): nothing lands before step 2. */
  async function postCommand(cmd: Extract<RoomCommand, { type: 'post' }>): Promise<PostResult> {
    const room = toRoom_(requireRoom(cmd.roomId))
    if (cmd.text.length > LIMITS.postTextMax) throw new BotRoomsError('TextTooLong', `${cmd.text.length} > ${LIMITS.postTextMax}`)
    const members = membersOf(room)
    const replyTo = quoteOf(cmd.replyToPostId, room.id)
    // 1. audience (same function as the client hint, 3.4 table); the quoted bot is addressed like an @.
    const resolved = audience(cmd.text, room, members, replyTo?.botId)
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
        commandId: cmd.commandId, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: undefined, replyTo,
      })
    } catch (error) {
      turns.releasePending(resolved.botIds.length)
      throw error
    }
    // 2.5. Only explicitly addressed bots get an item. Its made event never wakes them twice.
    const items = services_().items
    const created = resolved.addressed ? await items.placeholdersFor(post, resolved.botIds) : []
    // 3. one reserve for the whole audience (preReserved: no second add, I17).
    let reserved: Awaited<ReturnType<TurnsFacade['reserve']>>
    try {
      reserved = await turns.reserve({ kind: 'post', roomId: room.id, postId: post.id }, resolved.botIds, snapshots, { preReserved: true })
    } catch (error) {
      turns.releasePending(resolved.botIds.length)
      if (created.length) await items.reclaimPlaceholders(post.id, created)
      if (resolved.botIds.length > 0) {
        await appendSystem(room.id, '未唤醒任何成员，请重新 @')
      }
      log('ui.reject', { reason: 'reserve-failed', error: String(error) })
      throw error instanceof BotRoomsError ? error : new BotRoomsError('InternalError', String(error))
    }
    // 4. delivery is the scheduler's; the reservation becomes the FIFO slot.
    await turns.pushFifo(reserved)
    log('post.accepted', { postId: post.id, audience: resolved.botIds })
    if (created.length) void items.summarize(post.id)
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
   * `cardsGone` (design 002): the room's posts are deleted, so only the wait tables are cleaned.
   */
  async function cancelApprovalCardsOf(turnOpId: string, cardsGone = false): Promise<void> {
    const svc = services_()
    for (const meta of svc.approval.pending().filter((entry) => entry.turnOpId === turnOpId)) {
      svc.approval.take(meta.callId)
      if (!cardsGone) await deps.posts.mutateCard(meta.postId, { state: 'cancelled' })
    }
    // S2: the turn's open question cards follow (turns.settle already denied their resolvers).
    for (const [callId, meta] of [...questionCards]) {
      if (meta.turnOpId !== turnOpId) continue
      questionCards.delete(callId)
      if (!cardsGone) await deps.posts.mutateCard(meta.postId, { state: 'cancelled' })
    }
  }

  /**
   * 4.1 续链: settle → append the reply → handoff-eval inline (I18: no enqueue to self).
   * Design 002 review B: for a room whose row is gone only the settle and the wait tables run (D6: the
   * slot must free) — no reply, no notice, no handoff, no card patch: the posts went with the room.
   */
  async function turnFinished(cmd: Extract<RoomCommand, { type: 'turn-finished' }>): Promise<void> {
    const svc = services_()
    const turn = svc.turns.get(cmd.turnOpId)
    if (turn === undefined) {
      // R5 purged the record with its room: nothing is left to settle (an existing room keeps TurnNotFound).
      if (table.get(cmd.roomId) === undefined) { dropRemovedBotRoom(cmd.roomId); return }
      throw new BotRoomsError('TurnNotFound', cmd.turnOpId)
    }
    const roomGone = table.get(cmd.roomId) === undefined
    // The record may be purged between the read above and the write: a gone room has nothing left to settle.
    // A room that exists keeps the plain call (its TurnNotFound stays a real error).
    const settle_ = async (settlement: Parameters<TurnsFacade['settle']>[1]): Promise<void> => {
      if (roomGone) {
        await svc.turns.settle(cmd.turnOpId, settlement).catch((error: unknown) => {
          if (error instanceof BotRoomsError && error.code === 'TurnNotFound') return false
          throw error
        })
        return
      }
      await svc.turns.settle(cmd.turnOpId, settlement)
    }
    // D-20 fix: a `bot.remove` deletes the bots row before its live turns' notices land; `rememberRemovedBot`
    // kept the name for those (bot, room) turns only.
    const bot = deps.bots.get(turn.botId)
    const removedKey = bot === undefined ? botRoomKey(turn.botId, turn.roomId) : undefined
    const removed = removedKey === undefined ? undefined : removedBots.get(removedKey)
    const name = bot?.name ?? removed?.name ?? turn.botId
    const claimRemovedName = (): void => {
      if (removedKey === undefined || removed === undefined) return
      log('room.botNameFallback', { botId: turn.botId, roomId: turn.roomId, turnOpId: cmd.turnOpId })
      removed.turns.delete(cmd.turnOpId)
      if (removed.turns.size === 0) removedBots.delete(removedKey)
    }
    if (cmd.output !== undefined) {
      await settle_({ kind: 'done', text: cmd.output })
      await cancelApprovalCardsOf(cmd.turnOpId, roomGone)
      if (roomGone) { dropRemovedBotRoom(turn.roomId); return }
      const reply = await deps.posts.append(cmd.roomId, {
        id: newId('p'), roomId: cmd.roomId, author: { kind: 'bot', botId: turn.botId, name }, kind: 'message', text: cmd.output,
        createdAt: now(), commandId: undefined, card: undefined, itemId: undefined, dispatchId: undefined, turnOpId: cmd.turnOpId,
      })
      replyOf.set(cmd.turnOpId, reply.id)
      claimRemovedName()
      try {
        await handoffEval(cmd.turnOpId)
      } catch (error) {
        console.error(`bot-rooms.rooms: handoff-eval after ${cmd.turnOpId} failed: ${String(error)}`)
      }
      // `handoff_result` turns are born with `handoffEvaluated: true` (I5), so `handoffEval` returns early; sync progress directly.
      if (turn.trigger.kind === 'handoff_result') {
        await svc.items.syncTurn({ ...turn, state: 'done', handoffEvaluated: true }, reply)
      }
      return
    }
    const reason = cmd.error ?? 'unknown failure'
    const cancelled = cmd.state === 'cancelled' || cmd.state === undefined && (reason === 'cancelled by user' || reason === 'plugin disposed')
    const failed = !cancelled && cmd.state === 'failed'
    // F2 / design 008 K12: both timeouts are settled `failed` (error light, retryable like F1); the notice says which deadline hit.
    const idleTimeout = failed && reason === 'timeout'
    const ceilingTimeout = failed && reason === 'ceiling'
    await settle_(cancelled ? { kind: 'cancelled', reason } : { kind: 'failed', reason })
    await cancelApprovalCardsOf(cmd.turnOpId, roomGone)
    if (roomGone) { dropRemovedBotRoom(turn.roomId); return }
    // Design 009 K7: the receipt turn is reserved before the post, so the card's result line is true when it lands (N5).
    const end: ReceiptEnd = { state: cancelled ? 'cancelled' : 'failed', error: reason }
    const receipt = await handoffReceiptOf(turn, end)
    // Design 009 K6: only the host knows whether `turn.retry` will be refused (the trigger sits under the clear point, the bot is gone) — the client's gate is the failure post's own seq, which lands above the point.
    const retryRefused = deps.bots.get(turn.botId) === undefined || svc.turns.retryRefused(turn.operationId)
    const retryHint = retryRefused ? '' : '，可点「重试」'
    await appendSystem(
      cmd.roomId,
      cancelled
        ? `${name} 的回合已取消（${reason}）`
        : idleTimeout
          ? `${name} 的回合已超时取消（${String(Math.round(LIMITS.turnRunMaxMs / 60_000))} 分钟没有新输出）${retryHint}`
          : ceilingTimeout
            ? `${name} 的回合已超时取消（超过运行时长上限）${retryHint}`
            : `${name} 回合失败：${reason}`,
      turnEndNoticeOf(turn, end, receipt, retryRefused),
      cmd.turnOpId,
    )
    claimRemovedName()
  }

  /**
   * Design 009 §4.1 ②–③ (K3 / K7, N2 / N5 / N6): the receipt the asker of a settled hand-off turn is owed —
   * `undefined` for any other turn and for a silent end; a target that declined before is a `declined` receipt
   * without a reservation. The decision is `receiptOutcomeOf`; this only gathers its inputs.
   */
  async function handoffReceiptOf(turn: Turn, end: ReceiptEnd): Promise<Receipt | undefined> {
    const svc = services_()
    // The kind rule is `receiptOutcomeOf`'s (N2); this only narrows for the mail / post reads below.
    if (turn.trigger.kind !== 'handoff') return undefined
    const mail = svc.handoff.infoOf(turn.trigger.mailId)
    const declined = svc.handoff.infoOf(resultMailId(turn.trigger.mailId)) !== undefined
    const outcome = receiptOutcomeOf({
      trigger: turn.trigger, end, declined,
      clear: { clearSeq: table.get(turn.roomId)?.clearPoint?.seq, fromPostSeq: deps.posts.get(turn.trigger.fromPostId)?.seq },
    })
    if (outcome === undefined) {
      return declined && mail !== undefined ? { botName: mailNameOf(mail.fromName, mail.fromBotId), targetName: mailNameOf(mail.toName, mail.toBotId), state: 'declined' } : undefined
    }
    if (mail === undefined) {
      log('handoff.receiptFailed', { mailId: turn.trigger.mailId, turnOpId: turn.operationId, code: 'MailNotFound' })
      return { botName: '', state: 'failed', detail: 'hand-off mail not found' }
    }
    return queueHandoffReceipt({ ...turn, trigger: turn.trigger }, mail, outcome, end.error)
  }

  /**
   * Never throws: the failure post is written after it and is the human's only backstop (N5), so the raw error
   * goes to the log and its code to the card — `reserve` rethrows whatever its storage retries ended with, not
   * only a BotRoomsError. A target whose bot row is gone still notifies the asker (`targetGone`: no retry button).
   */
  async function queueHandoffReceipt(turn: HandoffTurn, mail: MailFacts, outcome: ReceiptOutcome, reason: string): Promise<Receipt> {
    const svc = services_()
    const { mailId } = turn.trigger
    // #31: the mail's own names first — the asker's row may be gone by the time the target's turn ends.
    const asker = mailNameOf(mail.fromName, mail.fromBotId)
    const targetName = mailNameOf(mail.toName, mail.toBotId)
    const names = { botName: asker, targetName }
    const failureOf = (error: unknown): Receipt => {
      log('handoff.receiptFailed', { mailId, turnOpId: turn.operationId, code: error instanceof BotRoomsError ? error.code : error instanceof Error ? error.name : 'Error', error: String(error) })
      return error instanceof BotRoomsError && error.code === 'NotMember'
        ? { ...names, state: 'absent' }
        : { ...names, state: 'failed', detail: receiptDetailOf(error instanceof BotRoomsError ? error.code : String(error)) }
    }
    try {
      // Read back after the settle: the winning settlement's attempts and `updatedAt` are what the id is made of (N1).
      // Depth (K4 / N3, `DECISIONS.md` O-1): the receipt continues the chain at the failed turn's own depth, which is the
      // asker's depth + 1 — the number `turns.turnDepth` would read from this committed mail; passed, not looked up again.
      await svc.turns.pushFifo(await reserveFresh({
        kind: 'handoff_failed', roomId: turn.roomId, mailId, targetName, outcome,
        error: cutTailAtCodeUnits(reason, LIMITS.handoffReceiptReasonMax),
        attempts: svc.turns.get(turn.operationId)?.attempts ?? turn.attempts,
        settledAt: svc.turns.updatedAtOf(turn.operationId) ?? now(),
      }, [mail.fromBotId], turn.depth))
      log('handoff.receiptQueued', { mailId, turnOpId: turn.operationId, asker: mail.fromBotId, outcome })
      return { ...names, state: deps.bots.get(mail.toBotId) === undefined ? 'targetGone' : 'notified' }
    } catch (error) {
      return failureOf(error)
    }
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
      if (turn.trigger.kind === 'post' || turn.trigger.kind === 'handoff' || turn.trigger.kind === 'handoff_failed') {
        await svc.items.syncTurn({ ...turn, handoffEvaluated: true }, reply)
      }
      return
    }
    try {
      // One reserve per target (I3 ids); an existing target turn is left to the push below / F17.
      // `DECISIONS.md` O-1: the target's depth is the handing turn's + 1 — passed here because the mail `turnDepth`
      // reads is written by the commit below, so a lookup at this point always answered 1 and the cap never fired.
      for (const mail of plan.mails) {
        await reserveFresh({ kind: 'handoff', roomId: turn.roomId, mailId: mail.mailId, fromPostId: reply.id }, [mail.toBotId], turn.depth + 1)
      }
    } catch (error) {
      // F31: nobody is committed; the retry button (or the startup scan) re-posts this command, and the
      // targets already reserved are picked up by that run (below) — never dropped, never pushed twice.
      await appendSystem(turn.roomId, `交接未完成（${String(error)}），可点「重试交接」`, { kind: 'handoff-incomplete', turnOpId })
      log('handoff.incomplete', { turnOpId, error: String(error) })
      throw error
    }
    // Mails first (commit), then delivery: the target's turn body reads the mail facts (4.1 step 4).
    await svc.handoff.commit(turnOpId, plan.targets.map((target) => target.botId))
    // The mail is committed. Neither a binding read nor a link/collaborator-item write may undo delivery (F5).
    await linkHandoffs({ ...svc, bots: deps.bots }, turn, plan.mails, log).catch(() => log('item.linkFailed', { turnOpId, error: 'binding' }))
    await pushReservedHandoffTargets(turn, plan, reply.id)
    const names = plan.targets.map((target) => deps.bots.get(target.botId)?.name ?? target.botId)
    // A hand-off to exactly one bot names its target's turn, so quoting 「已交接给 X」 reaches X (2026-12-18).
    const single = plan.targets.length === 1 && plan.mails.length === 1
      ? operationIdFor({ kind: 'handoff', roomId: turn.roomId, mailId: plan.mails[0]!.mailId, fromPostId: reply.id }, plan.targets[0]!.botId)
      : undefined
    await appendSystem(turn.roomId, `已交接给 ${names.join('、')}`, undefined, single)
  }

  /**
   * Every target turn of the plan that is still `reserved` goes to the FIFO: the ones reserved just
   * now and the ones an earlier run left behind when a later target failed (F31) or that the startup
   * replay already holds (F34 / F17). A turn already in a FIFO is pushed twice at worst; the pump
   * drops the second dequeuing once its twin left `reserved`, and the count is unchanged (I17).
   */
  async function pushReservedHandoffTargets(turn: Turn, plan: HandoffPlan, replyId: string): Promise<void> {
    const svc = services_()
    const ready = plan.mails
      .map((mail) => svc.turns.get(operationIdFor({ kind: 'handoff', roomId: turn.roomId, mailId: mail.mailId, fromPostId: replyId }, mail.toBotId)))
      .filter((candidate): candidate is Turn => candidate !== undefined && candidate.state === 'reserved')
    if (ready.length > 0) await svc.turns.pushFifo(ready)
  }

  /**
   * Reserves only the turns that do not exist yet; the caller pushes every reserved target when its
   * own writes are complete. An existing turn (a replayed handoff-eval, F35) is never counted twice (I17).
   * `depth` is the created turns' chain depth (`ReserveOptions.depth`); absent → turns derives it from the trigger.
   */
  async function reserveFresh(trigger: TurnTrigger, botIds: readonly string[], depth?: number): Promise<readonly Turn[]> {
    const svc = services_()
    const fresh = botIds.filter((botId) => svc.turns.get(operationIdFor(trigger, botId)) === undefined)
    if (fresh.length === 0) return []
    return svc.turns.reserve(trigger, fresh, undefined, depth === undefined ? undefined : { depth })
  }

  /**
   * `DECISIONS.md` O-1: the depth of the turn a mail was sent from — the mail's `srcTurnOpId` record. The result mail is
   * committed before its `handoff_result` turn is reserved, so this is the same read `turns.turnDepth` makes; `undefined`
   * when either is gone (cleared / purged) and turns falls back to its own lookup, as before.
   */
  function sourceDepthOf(mailId: string): number | undefined {
    const svc = services_()
    const source = svc.handoff.infoOf(mailId)?.srcTurnOpId
    return source === undefined ? undefined : svc.turns.get(source)?.depth
  }

  /**
   * Items pump → wake the owner (F26 / F32). Resolves `{ sent: true }` when the wake turn is queued;
   * `{ sent: false }` when the mail was settled here (F32: the owner left the room — no backoff can
   * help, the pump must not overwrite it with `sent`). A full global count is thrown as
   * `GlobalTurnQueueFull` so the pump applies the F26 backoff itself — the handler marks nothing.
   */
  async function wake(cmd: Extract<RoomCommand, { type: 'wake' }>): Promise<{ readonly sent: boolean }> {
    const svc = services_()
    const item = svc.items.recordOf(cmd.itemId)
    if (item === undefined) throw new BotRoomsError('ItemNotFound', cmd.itemId)
    try {
      await svc.turns.pushFifo(await reserveFresh({ kind: 'wake', roomId: cmd.roomId, eventId: cmd.eventId }, [cmd.botId]))
    } catch (error) {
      if (!(error instanceof BotRoomsError)) throw error
      if (error.code !== 'NotMember') throw error
      // F32: the owner is gone from the room → nobody can be woken; give up at once. The pump's own
      // give-up notice carries the 「重发」 button (mail-failed); its text names the real reason here.
      await svc.items.owe(cmd.itemId, cmd.eventId, 'failed', `工单 #${String(item.number)} 的 owner 已不在房间，事件未唤醒；把成员加回房间后可点「重发」`)
      return { sent: false }
    }
    return { sent: true }
  }

  /**
   * Design 009 §4.2 ② (DW1 / DW5, N5 / N8): the receipt a settled dispatch owes its bot — its turn is reserved first,
   * then the human's line is written, so `receipt.state` is true when it lands. The reservation never throws out of
   * here: the raw error goes to the log, its code to the post (NotMember = the bot left the room → `absent`).
   */
  async function workerFailed(cmd: Extract<RoomCommand, { type: 'worker-failed' }>): Promise<void> {
    const svc = services_()
    const botName = nameOf(cmd.botId)
    const trigger: TurnTrigger = { kind: 'worker_failed', roomId: cmd.roomId, dispatchId: cmd.dispatchId, ...(cmd.cardPostId === undefined ? {} : { cardPostId: cmd.cardPostId }), outcome: cmd.outcome }
    let turnOpId: string | undefined
    let receipt: Receipt
    try {
      await svc.turns.pushFifo(await reserveFresh(trigger, [cmd.botId]))
      receipt = { botName, state: 'notified' }
      // Only a reserved receipt has a turn the line's quote can reach (a client quotes a notice through its turnOpId).
      turnOpId = operationIdFor(trigger, cmd.botId)
      log('dispatch.receiptQueued', { dispatchId: cmd.dispatchId, botId: cmd.botId, outcome: cmd.outcome })
    } catch (error) {
      const code = error instanceof BotRoomsError ? error.code : error instanceof Error ? error.name : 'Error'
      log('dispatch.receiptFailed', { dispatchId: cmd.dispatchId, code, error: String(error) })
      receipt = error instanceof BotRoomsError && error.code === 'NotMember' ? { botName, state: 'absent' } : { botName, state: 'failed', detail: receiptDetailOf(error instanceof BotRoomsError ? error.code : String(error)) }
    }
    const { text, notice } = workerReceiptPost(cmd.outcome, cmd.task, svc.dispatch.get(cmd.dispatchId)?.reason ?? 'unknown failure', receipt, cmd.dispatchId)
    await appendSystem(cmd.roomId, text, notice, turnOpId, cmd.dispatchId)
  }

  /* ------------------------------------------------------------------ Facade */

  const module: RoomsModule = {
    bind(services__) {
      services = services__
    },
    rememberRemovedBot(botId, name) {
      const svc = services_()
      for (const turn of svc.turns.list()) {
        // Only a delivered turn still reports `turn-finished` after `cancelBot`; a reserved one is settled silently.
        if (turn.botId !== botId || turn.state !== 'delivered') continue
        const key = botRoomKey(botId, turn.roomId)
        const entry = removedBots.get(key)
        if (entry === undefined) removedBots.set(key, { name, turns: new Set([turn.operationId]) })
        else entry.turns.add(turn.operationId)
      }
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
      // A bot whose removal is under way reads as gone here (`host/bots`), and a removal that starts while
      // this create is queued sees the room on the write chain and refuses (BotInRoom) — never a ghost member.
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

    post: (cmd) => enqueue({ type: 'post', commandId: cmd.commandId, roomId: cmd.roomId, authorId: cmd.authorId, text: cmd.text, replyToPostId: cmd.replyToPostId }, 'user') as Promise<PostResult>,

    markRead(roomId) {
      requireRoom(roomId)
      viewing = roomId
      lastRead.set(roomId, deps.storage.posts.lastSeq(roomId))
      publish(roomId)
    },

    async addMember(roomId, botId, permission) {
      const record = requireRoom(roomId)
      if (deps.bots.get(botId) === undefined) throw new BotRoomsError('BotNotFound', botId)
      // `NotMember` means "is not a member"; an idempotent repeat is a bad request, not that.
      if (record.memberIds.includes(botId)) throw new BotRoomsError('invalidRequest', `${botId} is already a member of ${roomId}`)
      if (record.memberIds.length >= LIMITS.membersPerRoomMax) throw new BotRoomsError('RoomFull', roomId)
      // Refused before the write: a member never joins with half a setting.
      const stored = permission === undefined ? undefined : memberPermissionOf(permission)
      await withStorageRetry(() => table.update(roomId, (current) => {
        // Design 002: judged inside the write chain — a bot whose removal is under way (or done) is not
        // found here, so a deleted bot never stays in `memberIds`; the same for a repeat that queued behind this one.
        if (deps.bots.get(botId) === undefined) throw new BotRoomsError('BotNotFound', botId)
        if (current.memberIds.includes(botId)) throw new BotRoomsError('invalidRequest', `${botId} is already a member of ${roomId}`)
        return withMemberPermissions({ ...current, memberIds: [...current.memberIds, botId] }, botId, stored ?? { inherit: true })
      }), retry)
      publish(roomId)
    },

    async setMemberPermission(roomId, botId, permission) {
      const record = requireRoom(roomId)
      if (!record.memberIds.includes(botId)) throw new BotRoomsError('NotMember', `${botId} is not a member of ${roomId}`)
      const stored = memberPermissionOf(permission)
      await withStorageRetry(() => table.update(roomId, (current) => withMemberPermissions(current, botId, stored)), retry)
      // Rule lists are not logged (a rule can name a private path); the mode is enough to tell the three states apart.
      const settings = stored.inherit ? undefined : stored.settings
      log('room.memberPermission.set', { roomId, botId, inherit: stored.inherit, mode: settings === undefined ? null : (settings.mode ?? null) })
      publish(roomId)
    },

    async removeMember(roomId, botId) {
      const record = requireRoom(roomId)
      if (!record.memberIds.includes(botId)) throw new BotRoomsError('NotMember', `${botId} is not a member of ${roomId}`)
      // Decision 11 / I10: removing the designated member degrades the mode in the same command.
      const degraded = record.replyMode === 'bot' && record.designatedBotId === botId
      await withStorageRetry(() => table.update(roomId, (current) => withMemberPermissions({
        ...current,
        memberIds: current.memberIds.filter((id) => id !== botId),
        ...(degraded ? { replyMode: 'mentions' as ReplyMode, designatedBotId: undefined } : {}),
      }, botId, { inherit: true })), retry)
      if (degraded) {
        const name = deps.bots.get(botId)?.name ?? botId
        await appendSystem(roomId, `${name} 已不在房间，回复模式改为仅回应 @`)
        log('room.replyModeDegraded', { roomId, botId })
      }
      // Design 003 N7: the bot's session of this room closes with its membership (the row is already written; a failure here is logged, never a refusal).
      await services_().turns.forgetSession(botId, roomId).catch((error: unknown) => { log('room.sessionCloseFailed', { roomId, botId, reason: String(error) }) })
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

    /**
     * Design 002 R1–R6, in this order (the startup sweep recovers a half-done removal by the same order):
     * R1 `requireRoom` → R2 the rooms row goes (the commit point: `reserve` refuses from here on) →
     * R3 every live turn is settled `cancelled` → R4 every running worker is cancelled → R5 the dependent
     * records, each through the module that owns its table (I16) → R6 this module's memory.
     */
    async remove(roomId) {
      const record = requireRoom(roomId)
      const svc = services_()
      // Read before R5 deletes the turns: `replyOf` is keyed by turn, not by room.
      const turnOpIds = svc.turns.list(roomId).map((turn) => turn.operationId)
      await withStorageRetry(() => table.delete(roomId), retry)
      log('room.removed', { roomId, name: record.name })
      let chunks = 0
      try {
        await svc.turns.cancelRoom(roomId)
        // Design 003 N7: the sessions of this room go with it — every member's session here closes and leaves its `backends` row.
        // After the commit point a session id that will not go is logged, not thrown (R3–R5 must still run): the
        // in-memory closes never throw; the row writes (forgetRoom's and forgetSession's) can (#7); the startup sweep
        // drops the entries of a room that is gone (`backend sessions` step).
        await svc.turns.forgetRoom(roomId).catch((error: unknown) => { log('room.sessionCloseFailed', { roomId, reason: String(error) }) })
        for (const botId of record.memberIds) await svc.turns.forgetSession(botId, roomId).catch((error: unknown) => { log('room.sessionCloseFailed', { roomId, botId, reason: String(error) }) })
        await svc.dispatch.cancelRoom(roomId)
        // The approval wait table is process memory: the `turn-finished` / `approval-resolved` that would
        // take these rows now meets the gate or a purged record, so they are taken here (the resolvers were
        // answered `cancelled` by the two steps above; the cards go with the posts).
        const dispatchIds = new Set(svc.dispatch.list().filter((entry) => entry.roomId === roomId).map((entry) => entry.id))
        for (const meta of svc.approval.pending()) {
          if (turnOpIds.includes(meta.turnOpId) || (meta.dispatchId !== undefined && dispatchIds.has(meta.dispatchId))) svc.approval.take(meta.callId)
        }
        // Every room that is left is kept: the purge methods delete what is outside the set.
        const kept = new Set(table.list().map((room) => room.id))
        await svc.items.purgeOrphans(kept)
        await svc.dispatch.purgeOrphans(kept)
        await svc.turns.purgeOrphans(kept)
        await svc.handoff.purgeOrphans(kept)
        chunks = await withStorageRetry(() => deps.posts.removeRoom(roomId), retry)
      } finally {
        // R6 runs whether or not R3–R5 completed: the row is gone, so a summary of this room in the index
        // would be a ghost room in `/state` until the next restart; the startup sweep finishes the rest.
        index.delete(roomId)
        lastRead.delete(roomId)
        // A drain still running keeps its own executor object; whatever it runs next meets the gate.
        executors.delete(roomId)
        for (const operationId of turnOpIds) replyOf.delete(operationId)
        for (const [callId, meta] of [...questionCards]) {
          if (meta.roomId === roomId) questionCards.delete(callId)
        }
        if (viewing === roomId) viewing = undefined
      }
      log('room.purged', { roomId, chunks })
    },

    /**
     * Design 004 C1–C6 (K3), in this order — the cancel-before-close half is `remove`'s R3 / R3.5 and
     * `removeMember`'s: C1 `requireRoom` → C2 every live turn of the room is settled `cancelled('history cleared')` →
     * C3 the room's sessions close and leave the `backends` rows → C3.5 every running worker of the room is
     * cancelled (its approval cards follow; the dispatch records stay) → C5 the clear point, the commit point
     * (`seq` is read inside the write chain: the executor still lands posts between C2 and C5) → C6 log + publish.
     * Nothing is deleted (N1 / N4): no purge, no `posts.removeRoom`, no `approval.take`, none of R6 — the room,
     * its posts, items, dispatches, `replyOf` and the wait tables all stay (a cleared `replyOf` would make a later
     * `handoffEval` throw InternalError). A failure before C5 rejects the command with the room unchanged (F9 / F10).
     */
    async clearHistory(roomId) {
      const record = requireRoom(roomId)
      const svc = services_()
      await svc.turns.cancelRoom(roomId, 'history cleared')
      await svc.turns.forgetRoom(roomId)
      // #7: a stored session id that will not go is a failure of the clear itself — before the commit point, so the
      // room is unchanged and the person can retry (F9). Swallowing it would let the next open resume the old context.
      for (const botId of record.memberIds) await svc.turns.forgetSession(botId, roomId)
      // The dispatch records stay (F7 / §10-9), so their reason must name the clear, not a removal.
      await svc.dispatch.cancelRoom(roomId, 'history cleared')
      // F1 at the commit too: a `remove` that landed while C2–C3.5 ran (every step awaits) took the row, and the
      // write below would fail as InternalError 500 — the client treats RoomNotFound like C1's (silently, `dropRoom`).
      requireRoom(roomId)
      const cleared = await withStorageRetry(() => table.update(roomId, (current) => ({
        ...current, clearPoint: { seq: deps.storage.posts.lastSeq(roomId), at: now() },
      })), retry)
      // The point is what the write returned (a retried write re-reads `lastSeq`); its type stays optional.
      log('room.historyCleared', { roomId, seq: cleared.clearPoint?.seq ?? 0 })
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
          if (post.turnOpId !== undefined && post.kind === 'message' && post.author.kind === 'bot') replyOf.set(post.turnOpId, post.id)
          // Design 4.3 审批等待表: the resolvers are process memory, so a card still `pending` after a restart
          // can never be answered (F9 / F18) → cancelled through the one card write path.
          if (post.card?.type === 'approval' && post.card.state === 'pending') {
            await enqueue({ type: 'card-patch', roomId: record.id, postId: post.id, patch: { state: 'cancelled' } }, 'system')
              .catch((error: unknown) => { console.error(`bot-rooms.rooms: cancelling a stale approval card ${post.id} failed: ${String(error)}`) })
          }
          // S2: the same for a turn question card (`callId` set): its resolver died with the process. An item question card is the items module's.
          if (post.card?.type === 'question' && post.card.state === 'open' && post.card.callId !== undefined) {
            await enqueue({ type: 'card-patch', roomId: record.id, postId: post.id, patch: { state: 'cancelled' } }, 'system')
              .catch((error: unknown) => { console.error(`bot-rooms.rooms: cancelling a stale question card ${post.id} failed: ${String(error)}`) })
          }
        }
      }
    },

    async recoverItemProgress() {
      // Reconcile existing rows only. Never recreate a reclaimed item or infer success from turn.state alone.
      const svc = services_()
      const { items, turns } = svc
      const reads = bindingReadsOf(svc)
      const sources = new Map<string, { roomId: string; sourcePostId: string }>()
      for (const item of items.list()) {
        if (!item.sourcePostId || item.status === 'done' || item.status === 'canceled') continue
        sources.set(`${item.roomId}:${item.sourcePostId}`, { roomId: item.roomId, sourcePostId: item.sourcePostId })
        const op = operationIdFor({ kind: 'post', postId: item.sourcePostId, roomId: item.roomId }, item.ownerId)
        let turn = turns.get(op)
        if (!turn) {
          const candidates = turns.list(item.roomId).filter((t) => {
            if (t.botId !== item.ownerId) return false
            if (t.trigger.kind !== 'handoff' && t.trigger.kind !== 'handoff_result' && t.trigger.kind !== 'handoff_failed') return false
            const match = boundItemOf(t, reads)
            return match.kind === 'item' && match.itemId === item.id
          })
          turn = candidates.at(-1)
        }
        if (!turn) continue
        const replyId = replyOf.get(turn.operationId)
        await items.syncTurn(turn, replyId ? deps.posts.get(replyId) : undefined)
      }
      for (const { roomId, sourcePostId } of sources.values()) {
        await items.reconcileHandoffClosure(roomId, sourcePostId)
      }
    },

    async recoverHandoffs() {
      // Runs after turns.recover(): a handoff-eval reserves turns, and the pending count must be rebuilt first (I17).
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
        for (const entry of [...executor.system, ...executor.user, ...executor.waiting]) entry.reject(new BotRoomsError('InternalError', 'plugin disposed'))
        executor.system.length = 0
        executor.user.length = 0
        executor.waiting.length = 0
      }
    },
  }

  return module
}
