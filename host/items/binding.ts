import { boundItemOf, distinctBindingOf, type BindingReads, type ItemBinding, type Turn } from '../../shared/domain/index.ts'
import type { Facade } from '../facade.ts'
import type { ItemsModule } from './index.ts'

type Sources = {
  turns: Facade['turns']
  items: Pick<Facade['items'], 'list' | 'itemIdOfEvent' | 'autoCreate'>
  handoff: Pick<Facade['handoff'], 'factsOf'>
}
type Log = (event: string, data: Record<string, unknown>) => void

export function bindingReadsOf({ items, turns, handoff }: Sources): BindingReads {
  return {
    itemsOfRoom: room => items.list(room),
    turnOf: id => turns.get(id),
    mailOf: id => handoff.factsOf(id),
    itemIdOfEvent: id => items.itemIdOfEvent(id),
  }
}

function report(result: ItemBinding, botId: string, roomId: string | undefined, log?: Log): ItemBinding {
  if (result.kind === 'none' && (result.reason === 'cycle' || result.reason === 'depth')) {
    log?.('item.bindingLost', { botId, roomId, reason: result.reason })
  }
  return result
}

/** Only a host-bound fork identity can narrow the scan to one turn. */
export function bindingOf(facade: Sources, botId: string, roomId?: string, turnOpId?: string, log?: Log): ItemBinding {
  if (facade.items.autoCreate === false) return { kind: 'none', reason: 'no-source' }
  const candidates = turnOpId === undefined ? facade.turns.list(roomId) : [facade.turns.get(turnOpId)]
  const active = candidates.filter((turn): turn is Turn => turn !== undefined && turn.botId === botId
    && turn.state === 'delivered' && (roomId === undefined || turn.roomId === roomId))
  return report(distinctBindingOf(active, bindingReadsOf(facade)), botId, roomId, log)
}

export async function linkHandoffs(svc: Sources & { items: Pick<ItemsModule, 'link'> }, turn: Turn,
  mails: readonly { mailId: string; toBotId: string }[], log: Log) {
  if (!svc.items.autoCreate) return
  const match = report(boundItemOf(turn, bindingReadsOf(svc)), turn.botId, turn.roomId, log)
  if (match.kind !== 'item') return
  for (const { mailId, toBotId } of mails) {
    try {
      await svc.items.link(match.itemId, { type: 'handoff', ref: mailId, toBotId }, { kind: 'bot', botId: turn.botId })
    } catch (error) {
      log('item.linkFailed', { itemId: match.itemId, error: error instanceof Error ? error.name : 'storage' })
    }
  }
}
