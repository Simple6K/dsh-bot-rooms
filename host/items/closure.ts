import { BINDING_DEPTH_MAX, closeGuard, isOpenItem, type Turn } from '../../shared/domain/index.ts'
import type { ItemEventRecord, ItemRecord } from '../storage/index.ts'
import type { ItemsDeps } from './index.ts'

export type ProgressCheck = (e: ItemEventRecord) => boolean

export const isHandoffLinkEvent = (e: ItemEventRecord): boolean =>
  e.kind === 'linked' && (e.data.link as { type?: string } | undefined)?.type === 'handoff'

export const hasManualLinks = (row: Pick<ItemRecord, 'links'>): boolean =>
  row.links.some(link => link.type !== 'handoff')

export const isAutoManagedEvent = (e: ItemEventRecord, isProgress: ProgressCheck): boolean =>
  e.kind === 'made' || isProgress(e) || (e.kind === 'edited' && e.actor.kind === 'system') || isHandoffLinkEvent(e)

/** Trace a turn back to its root human post id (if any) within BINDING_DEPTH_MAX hops. */
export function rootPostIdOf(turn: Turn, deps: Pick<ItemsDeps, 'turnOf' | 'mailOf'>): string | undefined {
  const visited = new Set<string>([turn.operationId])
  let current: Turn | undefined = turn
  let depth = 0
  while (current && current.roomId === turn.roomId) {
    const trigger: Turn['trigger'] = current.trigger
    if (trigger.kind === 'post') return trigger.postId
    if (trigger.kind !== 'handoff' && trigger.kind !== 'handoff_result' && trigger.kind !== 'handoff_failed') return undefined
    if (depth++ >= BINDING_DEPTH_MAX) return undefined
    const mail: { readonly srcTurnOpId: string } | undefined = deps.mailOf?.(trigger.mailId)
    if (!mail) return undefined
    const prev: Turn | undefined = deps.turnOf?.(mail.srcTurnOpId)
    if (!prev || visited.has(prev.operationId) || prev.roomId !== turn.roomId) return undefined
    visited.add(prev.operationId)
    current = prev
  }
  return undefined
}

/** True when any non-declined turn belonging to `sourcePostId` in `roomId` is still queued, running, or pending handoff evaluation. */
export function hasPendingTurnsInSource(
  roomId: string,
  sourcePostId: string,
  excludeOpId: string | undefined,
  deps: Pick<ItemsDeps, 'turnsOfRoom' | 'turnOf' | 'mailOf' | 'isHandoffDeclined'>,
): boolean {
  if (!deps.turnsOfRoom) return false
  for (const turn of deps.turnsOfRoom(roomId)) {
    if (turn.operationId === excludeOpId) continue
    if (turn.trigger.kind === 'handoff' && deps.isHandoffDeclined?.(turn.trigger.mailId)) continue
    const pending = turn.state === 'reserved' || turn.state === 'delivered' || (turn.state === 'done' && !turn.handoffEvaluated)
    if (!pending) continue
    if (rootPostIdOf(turn, deps) === sourcePostId) return true
  }
  return false
}

/** True when every outgoing hand-off link on `row` is no longer in flight (declined hand-offs are settled for takeover). */
export function allOutgoingHandoffsSettled(
  row: Pick<ItemRecord, 'links'>,
  deps: Pick<ItemsDeps, 'turnOf' | 'isHandoffDeclined'>,
): boolean {
  for (const link of row.links) {
    if (link.type !== 'handoff') continue
    if (deps.isHandoffDeclined?.(link.ref)) continue
    const targetTurn = deps.turnOf?.(`turn:mail:${link.ref}`)
    if (targetTurn && (targetTurn.state === 'reserved' || targetTurn.state === 'delivered' || (targetTurn.state === 'done' && !targetTurn.handoffEvaluated))) {
      return false
    }
  }
  return true
}

/**
 * Compute the greatest fixed-point set of open hand-off items in `groupRows` that can safely cascade to `done`.
 * Handles linear chains (`A → B → C`), fan-outs (`A → B & C`), and mutual ping-pongs (`A → B → C → B → A`)
 * without deadlocking, while preserving `needs_you`, `ask`, manual links, dispatches, declines, and failures.
 */
export function cascadeHandoffDoneIds(
  groupRows: readonly ItemRecord[],
  deps: Pick<ItemsDeps, 'openWorkOf' | 'hasDispatches' | 'turnOf' | 'isHandoffDeclined'>,
  isProgress: ProgressCheck,
): ReadonlySet<string> {
  if (!groupRows.some(r => r.status === 'done')) return new Set()
  const byId = new Map(groupRows.map(r => [r.id, r]))
  const byOwner = new Map(groupRows.map(r => [r.ownerId, r]))
  const candidates = new Map<string, ItemRecord>()
  for (const row of groupRows) {
    if (!isOpenItem(row.status) || row.ask || hasManualLinks(row)) continue
    const handoffs = row.links.filter((l): l is Extract<ItemRecord['links'][number], { type: 'handoff' }> => l.type === 'handoff')
    if (handoffs.length === 0) continue
    if (deps.hasDispatches?.(row.id) || !closeGuard(row, deps.openWorkOf(row.id)).ok) continue
    const untouchedAuto = row.events.every(e => isAutoManagedEvent(e, isProgress))
    const waitingOnHandoff = row.status === 'waiting' && row.events.every(e =>
      isAutoManagedEvent(e, isProgress)
      || (e.kind === 'status' && e.actor.kind === 'bot' && e.actor.botId === row.ownerId && (e.data.to === 'working' || e.data.to === 'waiting')),
    )
    if (!untouchedAuto && !waitingOnHandoff) continue
    const allTargetsCompletedTurn = handoffs.every(link => {
      if (deps.isHandoffDeclined?.(link.ref)) return false
      const targetTurn = deps.turnOf?.(`turn:mail:${link.ref}`)
      return targetTurn !== undefined && targetTurn.state === 'done' && targetTurn.handoffEvaluated
    })
    if (!allTargetsCompletedTurn) continue
    candidates.set(row.id, row)
  }
  const settled = new Set<string>([
    ...groupRows.filter(r => r.status === 'done').map(r => r.id),
    ...candidates.keys(),
  ])
  let pruned = true
  while (pruned && settled.size > 0) {
    pruned = false
    for (const id of settled) {
      const row = byId.get(id)!
      const ok = row.links.every(link => {
        if (link.type !== 'handoff') return true
        if (row.status === 'done' && deps.isHandoffDeclined?.(link.ref)) return true
        if (deps.isHandoffDeclined?.(link.ref)) return false
        const targetTurn = deps.turnOf?.(`turn:mail:${link.ref}`)
        if (!targetTurn || targetTurn.state !== 'done' || !targetTurn.handoffEvaluated) return false
        const target = byOwner.get(link.toBotId)
        return target !== undefined && settled.has(target.id)
      })
      if (!ok) {
        settled.delete(id)
        pruned = true
      }
    }
  }
  return new Set([...candidates.keys()].filter(id => settled.has(id)))
}
