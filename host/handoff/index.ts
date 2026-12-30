/**
 * host/handoff (design 3.4 `HandoffFacade`, I5, 4.1 handoff-eval, C1 / C7): table `mails` is the
 * only authority here; `Turn.handedTo` / `handoffEvaluated` are written by `turns.markHanded`
 * (turns owns its table). Mail ids are deterministic (`<srcTurnOpId>:<toBotId>`, the source hashed past
 * `LIMITS.mailIdMax`), so a re-run plan / commit meets the same record and is a no-op.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { handoffTargets, mailId } from '../../shared/domain/index.ts'
import type { BotsFacade, HandoffFacade, HandoffPlan, RoomsFacade, TurnsFacade } from '../facade.ts'
import type { MailRecord, Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface HandoffDeps {
  readonly storage: Pick<Storage, 'mails'>
  readonly bots: Pick<BotsFacade, 'get'>
  readonly rooms: Pick<RoomsFacade, 'get' | 'enqueue'>
  readonly turns: Pick<TurnsFacade, 'markHanded' | 'get'>
  /** The chain depth cap `plan` applies (the plugin config `handoffs.depthMax`); default `LIMITS.handoffDepthMax`. */
  readonly depthMax?: number | undefined
  readonly now?: (() => number) | undefined
  readonly retry?: RetryOptions | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface MailFacts {
  readonly type: MailRecord['type']
  readonly fromBotId: string
  readonly toBotId: string
  readonly srcTurnOpId: string
  readonly reason: string | undefined
  /** #31: the names as committed (absent on rows written before the field); the receipt reads these before `bots`. */
  readonly fromName: string | undefined
  readonly toName: string | undefined
}

export interface HandoffModule extends HandoffFacade {
  /** `turns` reads mail facts for the handoff / handoff_result turn bodies. */
  infoOf(mailId: string): MailFacts | undefined
  /** 5.3 / F35: re-enqueue `handoff_result` mails that are owed, or sent without their turn. */
  recover(): Promise<number>
  /**
   * Design 002 startup step 0: deletes every mail whose `roomId` is not in the set, so `recover` never
   * re-posts a handoff into a room that is gone. Returns the number of records deleted. Only `has`
   * is read, when a record is judged (the startup sweep passes a live view of the `rooms` table).
   */
  purgeOrphans(roomIds: Pick<ReadonlySet<string>, 'has'>): Promise<number>
}

/** Mail ids carry `:`; record keys must be path segments. */
export function mailKey(id: string): string {
  return id.replaceAll(':', '__')
}

/** The `handoff_result` mail a rejection writes; deterministic so a repeated reject is idempotent. */
export function resultMailId(handoffId: string): string {
  return `${handoffId}:result`
}

export function createHandoff(deps: HandoffDeps): HandoffModule {
  const table = deps.storage.mails
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? (() => undefined)
  const depthMax = deps.depthMax ?? LIMITS.handoffDepthMax
  const recordOf = (id: string): MailRecord | undefined => table.get(mailKey(id))
  /**
   * #31: the names a mail is committed with, read from `bots` now (a removed bot has no row, so none is written);
   * a result mail inherits the asker's name from the mail it answers when `bots` no longer has it.
   */
  const namesOf = (fromBotId: string, toBotId: string, answered?: MailRecord): Pick<MailRecord, 'fromName' | 'toName'> => {
    const fromName = deps.bots.get(fromBotId)?.name
    const toName = deps.bots.get(toBotId)?.name ?? answered?.fromName
    return { ...(fromName === undefined ? {} : { fromName }), ...(toName === undefined ? {} : { toName }) }
  }

  /** First write only: a re-run meets the existing record and leaves it alone. */
  const writeMail = (record: MailRecord): Promise<void> =>
    withStorageRetry(async () => {
      if (table.get(mailKey(record.id)) === undefined) await table.create(mailKey(record.id), record)
    }, retry)

  return {
    factsOf(id) { return this.infoOf(id) },
    infoOf: (id) => {
      const record = recordOf(id)
      return record === undefined
        ? undefined
        : { type: record.type, fromBotId: record.fromBotId, toBotId: record.toBotId, srcTurnOpId: record.srcTurnOpId, reason: record.reason, fromName: record.fromName, toName: record.toName }
    },

    async plan(post: Parameters<HandoffFacade['plan']>[0], turn: Parameters<HandoffFacade['plan']>[1]): Promise<HandoffPlan> {
      const room = deps.rooms.get(post.roomId)
      if (room === undefined) throw new BotRoomsError('RoomNotFound', post.roomId)
      const members = room.memberIds.flatMap((botId) => {
        const bot = deps.bots.get(botId)
        return bot === undefined ? [] : [{ id: bot.id, name: bot.name, paused: bot.paused }]
      })
      const targets = handoffTargets({ reply: post.text, speakerBotId: turn.botId, members, handedTo: turn.handedTo, depth: turn.depth }, depthMax)
      return { targets, mails: targets.map((target) => ({ mailId: mailId(turn.operationId, target.botId), toBotId: target.botId })) }
    },

    async commit(turnOpId, handedTo) {
      const turn = deps.turns.get(turnOpId)
      if (turn === undefined) throw new BotRoomsError('TurnNotFound', turnOpId)
      for (const botId of handedTo) {
        await writeMail({
          id: mailId(turnOpId, botId), type: 'handoff', state: 'sent', roomId: turn.roomId, fromBotId: turn.botId, toBotId: botId,
          srcTurnOpId: turnOpId, createdAt: now(),
          ...namesOf(turn.botId, botId),
        })
      }
      // turns writes its own table (I16 / C1); handedTo only grows.
      await deps.turns.markHanded(turnOpId, handedTo)
      if (handedTo.length > 0) log('handoff.woken', { turnOpId, to: handedTo })
    },

    async reply(botId, handoffId, accept, reason) {
      const mail = recordOf(handoffId)
      if (mail === undefined || mail.type !== 'handoff' || mail.toBotId !== botId) {
        throw new BotRoomsError('NotAddressee', `${botId} → ${handoffId}`)
      }
      const resultId = resultMailId(handoffId)
      if (mail.answered === true) {
        // A decline is recorded as the result mail; the same answer again is a no-op (C13).
        const declinedBefore = recordOf(resultId) !== undefined
        if (declinedBefore !== accept) return
        throw new BotRoomsError('AlreadyAnswered', handoffId)
      }
      await withStorageRetry(() => table.update(mailKey(handoffId), (current) => ({
        ...current, answered: true,
      })), retry)
      if (accept) {
        log('handoff.accepted', { handoffId, botId })
        return
      }
      await writeMail({
        id: resultId, type: 'handoff_result', state: 'owed', roomId: mail.roomId, fromBotId: botId, toBotId: mail.fromBotId,
        srcTurnOpId: mail.srcTurnOpId, ...(reason === undefined ? {} : { reason }), createdAt: now(),
        // The result mail is the target's answer: its names are the target's own and the asker's as the asker's mail recorded them.
        ...namesOf(botId, mail.fromBotId, mail),
      })
      // Enqueue failure leaves the mail `owed`: the model may call again, the startup scan re-posts it (F35).
      await deps.rooms.enqueue({ type: 'handoff-result', roomId: mail.roomId, mailId: resultId }, 'user')
      await withStorageRetry(() => table.update(mailKey(resultId), (current) => ({ ...current, state: 'sent' })), retry)
      log('handoff.declined', { handoffId, botId })
    },

    async recover() {
      let posted = 0
      for (const record of table.list()) {
        if (record.type !== 'handoff_result') continue
        const turnExists = deps.turns.get(`turn:mail:${record.id}`) !== undefined
        if (record.state !== 'owed' && turnExists) continue
        await deps.rooms.enqueue({ type: 'handoff-result', roomId: record.roomId, mailId: record.id }, 'user')
        if (record.state === 'owed') {
          await withStorageRetry(() => table.update(mailKey(record.id), (current) => ({ ...current, state: 'sent' })), retry)
        }
        posted += 1
      }
      return posted
    },

    async purgeOrphans(roomIds) {
      let purged = 0
      for (const record of table.list()) {
        if (roomIds.has(record.roomId)) continue
        await withStorageRetry(() => table.delete(mailKey(record.id)), retry)
        purged += 1
        log('handoff.purged', { mailId: record.id, roomId: record.roomId })
      }
      return purged
    },
  }
}

