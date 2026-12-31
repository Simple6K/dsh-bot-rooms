import { boundItemOf, distinctBindingOf, isOpenItem, type BindingReads, type BotItem, type ItemActor, type ItemBinding, type Turn } from '../../shared/domain/index.ts'
import type { Facade } from '../facade.ts'
import type { ItemsModule } from './index.ts'

type Sources = {
  turns: Facade['turns']
  items: Pick<Facade['items'], 'list' | 'itemIdOfEvent' | 'autoCreate'>
  handoff: Pick<Facade['handoff'], 'factsOf'>
}
type AdoptSources = Sources & {
  bots: Pick<Facade['bots'], 'get'>
  items: Pick<Facade['items'], 'list' | 'itemIdOfEvent' | 'autoCreate' | 'get' | 'edit'>
}
type Log = (event: string, data: Record<string, unknown>) => void

/** Strip any leading `@<ownerName>` mention(s) + trailing whitespace/punctuation from a placeholder title. */
export function stripLeadingMention(title: string, ownerName?: string): string {
  let text = title.trim()
  if (ownerName && ownerName.trim().length > 0) {
    const escaped = ownerName.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    text = text.replace(new RegExp(`^(?:@${escaped}[\\s,，:：、]+)+`, 'iu'), '')
  }
  return text.trim()
}

/** Normalize an item title for duplicate detection, stripping any leading `@<ownerName>` from placeholder titles. */
export function normalizeItemTitle(title: string, ownerName?: string): string {
  return stripLeadingMention(title, ownerName).replace(/\s+/gu, ' ').toLowerCase()
}

/**
 * Reuse the turn's bound open auto-created item when a bot redundantly calls `item_add` / `item-add` with the
 * same normalized title (e.g. matching either the model summary or the `@Bot ...` first-line placeholder).
 * Distinct titles (sub-tasks) return `undefined` so a separate manual item is still created.
 */
export async function adoptBoundItemOnAdd(
  facade: AdoptSources,
  input: {
    readonly botId: string
    readonly roomId: string
    readonly turnOpId?: string | undefined
    readonly title: string
    readonly description?: string | undefined
    readonly doneMeans?: string | undefined
    readonly actor: ItemActor
  },
  log?: Log,
): Promise<BotItem | undefined> {
  const bound = bindingOf(facade, input.botId, input.roomId, input.turnOpId, log)
  if (bound.kind !== 'item') return undefined
  const existing = facade.items.get(bound.itemId)
  if (!existing || existing.sourcePostId === undefined || !isOpenItem(existing.status)
    || existing.ownerId !== input.botId || existing.roomId !== input.roomId) return undefined
  const ownerName = facade.bots.get(input.botId)?.name
  const cleanTitle = input.title.trim()
  const normNew = normalizeItemTitle(cleanTitle, ownerName)
  if (!normNew || normNew !== normalizeItemTitle(existing.title, ownerName)) return undefined
  const patch = {
    ...(cleanTitle !== existing.title ? { title: cleanTitle } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.doneMeans !== undefined ? { doneMeans: input.doneMeans } : {}),
  }
  const result = Object.keys(patch).length > 0 ? await facade.items.edit(existing.id, patch, input.actor) : existing
  log?.('item.addDeduped', { botId: input.botId, itemId: result.id })
  return result
}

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

export async function linkHandoffs(
  svc: Sources & { bots: Pick<Facade['bots'], 'get'>; items: Pick<ItemsModule, 'link' | 'get' | 'ensureHandoffItem'> },
  turn: Turn,
  mails: readonly { mailId: string; toBotId: string }[],
  log: Log,
) {
  if (!svc.items.autoCreate) return
  const match = report(boundItemOf(turn, bindingReadsOf(svc)), turn.botId, turn.roomId, log)
  if (match.kind !== 'item') return
  const sourceItem = svc.items.get(match.itemId)
  const canCollaborate = sourceItem !== undefined && sourceItem.sourcePostId !== undefined && sourceItem.status !== 'canceled'
  const cleanTitle = canCollaborate
    ? (stripLeadingMention(sourceItem.title, svc.bots.get(sourceItem.ownerId)?.name) || sourceItem.title.trim())
    : ''
  for (const { mailId, toBotId } of mails) {
    try {
      await svc.items.link(match.itemId, { type: 'handoff', ref: mailId, toBotId }, { kind: 'bot', botId: turn.botId })
    } catch (error) {
      log('item.linkFailed', { itemId: match.itemId, error: error instanceof Error ? error.name : 'storage' })
    }
    if (canCollaborate && cleanTitle.length > 0) {
      try {
        await svc.items.ensureHandoffItem({
          roomId: turn.roomId, sourcePostId: sourceItem.sourcePostId!, ownerBotId: toBotId, title: cleanTitle, fromBotId: turn.botId,
        })
      } catch (error) {
        log('item.handoffPlaceholderFailed', {
          postId: sourceItem.sourcePostId, fromBotId: turn.botId, toBotId, error: error instanceof Error ? error.name : 'storage',
        })
      }
    }
  }
}
