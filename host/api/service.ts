/**
 * Facade → HTTP (design 3.4 `host/api` rows, 4.2 read path, F22): the command dispatcher (zod →
 * Facade → `CommandResult`, deduplicated through the `commands` table), the `/state` snapshot
 * (`atSeq` sampled before any table read, C6) and `/resource` pages.
 */
import { STATE_POSTS_TAIL } from '../../shared/protocol/constants.ts'
import { CommandRequestSchema, type CommandDto, type CommandRequest, type CommandResult } from '../../shared/protocol/commands.ts'
import type { ResourcePage, StateDto } from '../../shared/protocol/dto.ts'
import type { ResourceQuery } from '../../shared/protocol/routes.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { BotRoomsApp } from '../app/index.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { boardEntryOf, botToDto, dispatchToDto, itemToDto, postToDto, roomToDto, summaryToDto, turnToDto } from './dto.ts'

export interface ApiService {
  state(roomId: string | undefined): StateDto
  /** undefined when the named resource does not exist (404). */
  resource(query: ResourceQuery): Promise<ResourcePage | undefined>
  dispatch(command: CommandDto): Promise<CommandResult>
  parseCommand(body: unknown): CommandRequest
}

export interface ApiServiceDeps {
  /** undefined when the storage domain did not open: reads answer empty, writes answer `storageUnavailable` (F16). */
  readonly app: BotRoomsApp | undefined
  /** `bus.latest`, read before any table for `atSeq` (C6). */
  readonly atSeq: () => number
  readonly epoch: () => string
  /** Whether the bot's agent kind has a backend (`BackendRegistry.backendFor`); false → DTO `backendUnavailable`. */
  readonly backendAvailable?: ((bot: Bot) => boolean) | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export function createApiService(deps: ApiServiceDeps): ApiService {
  const app = deps.app
  const facade = app?.facade
  const log = deps.log ?? (() => undefined)
  /** F22 in-flight half: commandId → the running execution (removed when it settles either way). */
  const inFlight = new Map<string, Promise<CommandResult>>()
  const botExtra = (bot: Bot): { readonly backendUnavailable?: boolean } =>
    deps.backendAvailable?.(bot) === false ? { backendUnavailable: true } : {}

  async function run(command: CommandDto): Promise<CommandResult> {
    if (app === undefined || facade === undefined) throw new BotRoomsError('storageUnavailable', 'the storage domain did not open')
    const { rooms, turns, items, approval, bots } = facade
    switch (command.type) {
      case 'bot.create': {
        const bot = await bots.create({
          name: command.name, avatarColor: command.avatarColor, workingDirs: command.workingDirs, agent: command.agent,
          ...(command.permission === undefined ? {} : { permission: command.permission }),
        })
        return { type: 'bot', id: bot.id }
      }
      case 'bot.update': {
        const bot = await bots.update(command.botId, command.patch)
        return { type: 'bot', id: bot.id }
      }
      case 'bot.import':
        await bots.importPack(command.botId, command)
        return { type: 'void' }
      case 'room.create': {
        const room = await rooms.create(command)
        return { type: 'room', id: room.id }
      }
      case 'room.post': {
        const result = await rooms.post({
          roomId: command.roomId, authorId: 'human', text: command.text, commandId: command.commandId,
          ...(command.replyToPostId === undefined ? {} : { replyToPostId: command.replyToPostId }),
        })
        return {
          type: 'post', postId: result.post.id, audience: [...result.audience], paused: [...result.paused],
          turns: result.turns.map((turn) => ({ operationId: turn.operationId, botId: turn.botId })),
        }
      }
      case 'room.markRead':
        rooms.markRead(command.roomId)
        return { type: 'void' }
      case 'room.addMember':
        await rooms.addMember(command.roomId, command.botId, command.permission)
        return { type: 'room', id: command.roomId }
      case 'room.setMemberPermission':
        await rooms.setMemberPermission(command.roomId, command.botId, command.permission)
        return { type: 'room', id: command.roomId }
      case 'room.removeMember': {
        const { degraded } = await rooms.removeMember(command.roomId, command.botId)
        return { type: 'room', id: command.roomId, ...(degraded ? { degraded } : {}) }
      }
      case 'room.setReplyMode':
        await rooms.setReplyMode(command.roomId, command.mode, command.designatedBotId)
        return { type: 'void' }
      // Design 002: both go straight to the Facade, never through a room executor (like `room.markRead`).
      // RoomNotFound / BotNotFound / BotInRoom keep their codes (404 / 404 / 409).
      case 'room.remove':
        await rooms.remove(command.roomId)
        return { type: 'void' }
      case 'bot.remove':
        await bots.remove(command.botId)
        return { type: 'void' }
      // Design 004 K2: the clear goes straight to the Facade too (never through the executor it cancels).
      case 'room.clearHistory':
        await rooms.clearHistory(command.roomId)
        return { type: 'void' }
      case 'room.setDefaultWorkingDir':
        await rooms.setDefaultWorkingDir(command.roomId, command.path)
        return { type: 'void' }
      case 'turn.retry':
        await turns.retry(command.operationId)
        return { type: 'void' }
      case 'turn.cancel':
        // #27: the stream's 「停止」 — the module owns the settlement and the notice, like the card's `dispatch.cancel` below.
        await turns.cancel(command.operationId)
        return { type: 'void' }
      case 'handoff.retry': {
        const turn = turns.get(command.turnOpId)
        if (turn === undefined) throw new BotRoomsError('TurnNotFound', command.turnOpId)
        // Design 004 F13: the same guard as `turn.retry` — a hand-off asked for before the clear point is not re-run.
        app.turns.refuseRetryBeforeClear(command.turnOpId)
        await rooms.enqueue({ type: 'handoff-eval', roomId: turn.roomId, turnOpId: command.turnOpId }, 'user')
        return { type: 'void' }
      }
      case 'item.create': {
        const item = await items.create({ roomId: command.roomId, ownerBotId: command.ownerBotId, title: command.title, ...(command.doneMeans === undefined ? {} : { doneMeans: command.doneMeans }), actor: { kind: 'human' } })
        return { type: 'item', id: item.id }
      }
      case 'item.answer': {
        if (command.postId !== undefined) {
          // S2: a turn question card (no item) — the post names the room and the pending question.
          const post = facade.posts.get(command.postId)
          if (post === undefined) throw new BotRoomsError('PostNotFound', command.postId)
          if (post.card?.type !== 'question' || post.card.callId === undefined) throw new BotRoomsError('invalidRequest', `${command.postId} is not a turn question card`)
          const callId = post.card.callId
          await rooms.enqueue({
            type: 'question-answer', roomId: post.roomId, postId: post.id, callId, answers: command.answers,
            // An older client sends only the joined entries: split them back on the 「、」 the card joined them with.
            choices: command.choices ?? command.answers.map((entry) => entry.split('→').at(-1)?.trim().split('、') ?? [entry]),
            reject: command.reject === true, ...(command.reason === undefined ? {} : { reason: command.reason }),
          }, 'user')
          return { type: 'void' }
        }
        const itemId = command.itemId as string
        const record = app.items.recordOf(itemId)
        if (record === undefined) throw new BotRoomsError('ItemNotFound', itemId)
        await rooms.enqueue({ type: 'item-answer', roomId: record.roomId, itemId, answers: command.answers }, 'user')
        return { type: 'void' }
      }
      case 'item.resend':
        // F26 「重发」: the items module refuses anything but a failed mail (bounded: one click, one more round).
        await app.items.resend(command.itemId, command.eventId)
        return { type: 'void' }
      case 'item.transition':
        await items.transition(command.itemId, command.to, { kind: 'human' }, command.note, command.force)
        return { type: 'void' }
      case 'approval.decide':
        await approval.decide(command.callId, command.decision, command.alwaysAllow)
        return { type: 'void' }
      case 'dispatch.cancel':
        // The worker card's 「取消派工」: the module owns the settlement (its own surface, like `items.resend` above).
        await app.dispatch.cancel(command.dispatchId, command.reason)
        return { type: 'void' }
    }
  }

  return {
    parseCommand: (body) => {
      const parsed = CommandRequestSchema.safeParse(body)
      if (!parsed.success) throw new BotRoomsError('invalidRequest', parsed.error.message)
      return parsed.data
    },

    async dispatch(command) {
      if (app === undefined || facade === undefined) throw new BotRoomsError('storageUnavailable', 'the storage domain did not open')
      // F22: a repeated commandId returns the first (successful) result; a thrown command is never recorded.
      const hit = app.storage.commands.lookup(command.commandId)
      if (hit.hit) return hit.result as CommandResult
      // ...including one that arrives while the first is still running (its post is queued in the room): the
      // same Promise, so the command runs once. The table is only the durable half of the dedup.
      const running = inFlight.get(command.commandId)
      if (running !== undefined) return running
      const execution = (async () => {
        const result = await run(command)
        await app.storage.commands.record(command.commandId, result)
        log('command.done', { type: command.type })
        return result
      })()
      inFlight.set(command.commandId, execution)
      try {
        return await execution
      } finally {
        inFlight.delete(command.commandId)
      }
    },

    state(roomId) {
      const atSeq = deps.atSeq()
      if (app === undefined || facade === undefined) {
        return { epoch: deps.epoch(), atSeq, bots: [], rooms: [], posts: [], items: [], turns: [] }
      }
      const room = roomId === undefined ? undefined : facade.rooms.get(roomId)
      return {
        epoch: deps.epoch(),
        atSeq,
        bots: facade.bots.list().map((bot) => botToDto(bot, botExtra(bot))),
        rooms: facade.rooms.summaries().map(summaryToDto),
        ...(room === undefined ? {} : { room: roomToDto(room) }),
        posts: room === undefined ? [] : app.storage.posts.all(room.id).slice(-STATE_POSTS_TAIL).map((post) => postToDto(post, { triggerSeqOf: (operationId) => app.turns.triggerSeqOf(operationId) })),
        items: room === undefined
          ? []
          : app.storage.items.list().filter((record) => record.roomId === room.id).map(itemToDto),
        turns: room === undefined
          ? []
          : app.turns.list(room.id).map((turn) => boardEntryOf(app.turns.recordOf(turn.operationId) as never, Date.now(), app.turns.activityOf(turn.operationId), app.turns.lineOf(turn.operationId))),
        // The selected room's dispatches feed BotLight `workerRunning` (design 4.3; a `dispatch` change refetches one).
        ...(room === undefined ? {} : { dispatches: app.storage.dispatches.list().filter((record) => record.roomId === room.id).map(dispatchToDto) }),
      }
    },

    async resource(query) {
      if (app === undefined || facade === undefined) throw new BotRoomsError('storageUnavailable', 'the storage domain did not open')
      switch (query.kind) {
        case 'post': {
          if (facade.rooms.get(query.roomId) === undefined) return undefined
          const page = await facade.posts.page(query.roomId, { beforeSeq: query.beforeSeq, limit: query.limit })
          const oldest = page[0]?.seq
          const exhausted = oldest === undefined || oldest <= 1
          return {
            kind: 'post', roomId: query.roomId,
            posts: page.map((post) => postToDto(app.storage.posts.get(query.roomId, post.id) as never, { triggerSeqOf: (operationId) => app.turns.triggerSeqOf(operationId) })),
            ...(exhausted ? {} : { nextBeforeSeq: oldest }),
          }
        }
        case 'item': {
          const record = app.items.recordOf(query.id)
          return record === undefined ? undefined : { kind: 'item', item: itemToDto(record) }
        }
        case 'turn': {
          const record = app.turns.recordOf(query.id)
          return record === undefined ? undefined : { kind: 'turn', turn: turnToDto(record) }
        }
        case 'bot': {
          const bot = facade.bots.get(query.id)
          if (bot === undefined) return undefined
          const [soul, memory] = await Promise.all([facade.bots.readSoul(bot.id), facade.bots.readMemory(bot.id)])
          return { kind: 'bot', bot: botToDto(bot, botExtra(bot)), ...(soul === '' ? {} : { soul }), ...(memory === '' ? {} : { memory }) }
        }
        case 'room': {
          const room = facade.rooms.get(query.id)
          return room === undefined ? undefined : { kind: 'room', room: roomToDto(room) }
        }
        case 'dispatch': {
          const record = app.storage.dispatches.get(query.id)
          return record === undefined ? undefined : { kind: 'dispatch', dispatch: dispatchToDto(record) }
        }
      }
    },
  }
}
