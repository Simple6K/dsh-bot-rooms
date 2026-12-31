import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { owedMail } from '../../shared/domain/index.ts'
import type { ItemsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { toItem, type ItemEventRecord, type ItemRecord } from '../storage/index.ts'
import { withStorageRetry } from '../storage/retry.ts'
import type { ItemsDeps } from './index.ts'

/** Serialize the existence check, number allocation and first write, including concurrent CLI creates. */
export function itemCreator(deps: ItemsDeps, kick: () => void): ItemsFacade['create'] {
  const table = deps.storage.items
  const now = deps.now ?? Date.now
  let queue = Promise.resolve()
  const create: ItemsFacade['create'] = async input => {
    if (input.sourcePostId !== undefined) {
      const found = table.list().find(r => r.sourcePostId === input.sourcePostId && r.roomId === input.roomId && r.ownerId === input.ownerBotId)
      if (found) return toItem(found)
    }
    const room = deps.rooms.get(input.roomId)
    if (room === undefined) throw new BotRoomsError('RoomNotFound', input.roomId)
    const owner = deps.bots.get(input.ownerBotId)
    if (owner === undefined) throw new BotRoomsError('BotNotFound', input.ownerBotId)
    if (table.size >= LIMITS.itemsMax) throw new BotRoomsError('invalidRequest', `${table.size} items >= ${LIMITS.itemsMax}`)
    if (input.title.trim().length === 0 || input.title.length > LIMITS.itemTitleMax) throw new BotRoomsError('invalidRequest', 'title')
    const number = Math.max(0, ...table.list().filter((record) => record.roomId === input.roomId).map((record) => record.number)) + 1
    const id = newId('item')
    const at = now()
    const record: ItemRecord = {
      id, number, titleSource: input.titleSource ?? 'first-line', roomId: input.roomId, ownerId: input.ownerBotId, ownerName: owner.name, title: input.title.trim(),
      ...(input.sourcePostId === undefined ? {} : { sourcePostId: input.sourcePostId }),
      description: input.description ?? null, doneMeans: input.doneMeans ?? null, status: 'planned', links: [],
      version: 1, lastEventId: '', events: [], createdAt: at, updatedAt: at,
    }
    const made: ItemEventRecord = {
      id: newId('evt'), kind: 'made', actor: input.actor, data: { title: record.title }, at,
      // A bot creating its own item needs no wake; a human creating one for the bot does.
      mail: input.mail === false || (input.actor.kind === 'bot' && input.actor.botId === input.ownerBotId) ? null : owedMail(at),
    }
    record.events = [made]
    record.lastEventId = made.id
    await withStorageRetry(() => table.create(id, record), deps.retry)
    deps.log?.('item.status', { itemId: id, status: 'planned' })
    if (made.mail) kick()
    return toItem(record)
  }
  return input => {
    const task = queue.then(() => create(input))
    queue = task.then(() => {}, () => {})
    return task
  }
}
