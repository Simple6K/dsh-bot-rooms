import { LIMITS } from '../protocol/limits.ts'
import type { BotItem, Turn } from './types.ts'

export const BINDING_DEPTH_MAX = LIMITS.handoffDepthHardMax
type Source = Pick<Turn, 'operationId' | 'botId' | 'roomId' | 'trigger'>
export interface BindingReads {
  itemsOfRoom(roomId: string): readonly Pick<BotItem, 'id' | 'ownerId' | 'sourcePostId'>[]
  turnOf(operationId: string): Source | undefined
  mailOf(mailId: string): { readonly srcTurnOpId: string } | undefined
  itemIdOfEvent(eventId: string): string | undefined
}
type Missing = { kind: 'none'; reason: 'no-source' | 'no-item' | 'not-owner' | 'depth' | 'cycle' }
export type ItemBinding = Missing | { kind: 'item'; itemId: string } | { kind: 'ambiguous'; itemIds: string[] }

function unique(ids: Iterable<string>, empty: Missing): ItemBinding {
  const itemIds = [...new Set(ids)]
  if (itemIds.length === 0) return empty
  return itemIds.length === 1 ? { kind: 'item', itemId: itemIds[0]! } : { kind: 'ambiguous', itemIds }
}

/** Follow the source, keeping the initial bot and room even when the mail changed owners. */
export function boundItemOf(turn: Source, reads: BindingReads, depth = 0, maxDepth: number = BINDING_DEPTH_MAX): ItemBinding {
  const visited = new Set<string>()
  const missing = { kind: 'none', reason: 'no-source' } as const
  let current: Source | undefined = turn
  while (current && current.roomId === turn.roomId && current.trigger.roomId === turn.roomId) {
    if (visited.has(current.operationId)) return { kind: 'none', reason: 'cycle' }
    visited.add(current.operationId)
    const trigger: Turn['trigger'] = current.trigger
    switch (trigger.kind) {
      case 'handoff':
      case 'handoff_result':
      case 'handoff_failed': {
        if (depth++ >= maxDepth) return { kind: 'none', reason: 'depth' }
        const mail = reads.mailOf(trigger.mailId)
        if (!mail) return missing
        current = reads.turnOf(mail.srcTurnOpId)
        break
      }
      case 'post':
      case 'wake': {
        const itemId = trigger.kind === 'wake' ? reads.itemIdOfEvent(trigger.eventId) : undefined
        const candidates = reads.itemsOfRoom(turn.roomId).filter(item =>
          trigger.kind === 'post' ? item.sourcePostId === trigger.postId : item.id === itemId)
        return unique(candidates.filter(item => item.ownerId === turn.botId).map(item => item.id),
          { kind: 'none', reason: candidates.length ? 'not-owner' : 'no-item' })
      }
      default: return missing
    }
  }
  return missing
}

export function distinctBindingOf(turns: readonly Source[], reads: BindingReads): ItemBinding {
  const ids: string[] = []
  let missing: Missing = { kind: 'none', reason: 'no-source' }
  let sawMissing = false
  for (const turn of turns) {
    const match = boundItemOf(turn, reads)
    if (match.kind === 'item') ids.push(match.itemId)
    else if (match.kind === 'ambiguous') ids.push(...match.itemIds)
    else {
      sawMissing = true
      if (missing.reason !== 'depth' && missing.reason !== 'cycle') missing = match
    }
  }
  const result = unique(ids, missing)
  if (sawMissing && result.kind === 'item') return missing
  return result
}
