import { BINDING_DEPTH_MAX, boundItemOf, closeGuard, firstNonEmptyLine, isOpenItem, parseMentions, type BindingReads, type BotItem, type ItemActor, type ItemLink, type Post, type TaskSplit, type Turn } from '../../shared/domain/index.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { ItemsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { toItem, type ItemRecord, type ItemEventRecord } from '../storage/index.ts'
import { withStorageRetry } from '../storage/retry.ts'
import { stripLeadingMention } from './binding.ts'
import { allOutgoingHandoffsSettled, cascadeHandoffDoneIds, hasManualLinks, hasPendingTurnsInSource, isAutoManagedEvent } from './closure.ts'
import type { ItemsDeps } from './index.ts'
import { createItemSummary } from './summary.ts'

type Handoff = Extract<ItemLink, { type: 'handoff' }>
// Automatic progress is not an owner edit. It must not prevent non-task reclamation.
const isProgress = (e: ItemEventRecord) => e.kind === 'status' && e.actor.kind === 'system' && typeof e.data.turnOpId === 'string'
const system = { kind: 'system' } as const
const reasonOf = (error: unknown) => error instanceof BotRoomsError ? error.code : 'storage'

export function createPlaceholders(deps: ItemsDeps, create: ItemsFacade['create']) {
  const table = deps.storage.items
  const now = deps.now ?? Date.now
  const log = deps.log ?? (() => undefined)
  const update = (id: string, transform: (row: ItemRecord) => ItemRecord) =>
    withStorageRetry(() => table.update(id, transform), deps.retry)

  function append(row: ItemRecord, kind: ItemEventRecord['kind'], data: ItemEventRecord['data'], actor: ItemActor = system): ItemRecord {
    const event = { id: newId('evt'), kind, data, actor, at: now(), mail: null }
    return { ...row, events: [...row.events, event], lastEventId: event.id, updatedAt: event.at, version: row.version + 1 }
  }

  const bindingReads = (): BindingReads => ({
    itemsOfRoom: room => table.list().filter(r => r.roomId === room).map(r => ({ id: r.id, ownerId: r.ownerId, sourcePostId: r.sourcePostId })),
    turnOf: id => deps.turnOf?.(id),
    mailOf: id => deps.mailOf?.(id),
    itemIdOfEvent: () => undefined,
  })

  async function ensureHandoffItem(input: {
    readonly roomId: string
    readonly sourcePostId: string
    readonly ownerBotId: string
    readonly title: string
    readonly fromBotId: string
  }): Promise<BotItem | undefined> {
    if (deps.itemsAutoCreate === false) return undefined
    const existing = table.list().find(row => row.sourcePostId === input.sourcePostId && row.roomId === input.roomId && row.ownerId === input.ownerBotId)
    if (existing) return toItem(existing)
    try {
      const item = await create({
        roomId: input.roomId, sourcePostId: input.sourcePostId, ownerBotId: input.ownerBotId,
        title: input.title, titleSource: 'model', actor: { kind: 'bot', botId: input.fromBotId }, mail: false,
      })
      log('item.handoffPlaceholderCreated', { postId: input.sourcePostId, itemId: item.id, fromBotId: input.fromBotId, toBotId: input.ownerBotId })
      return item
    } catch (error) {
      log('item.handoffPlaceholderFailed', { postId: input.sourcePostId, fromBotId: input.fromBotId, toBotId: input.ownerBotId, reason: reasonOf(error) })
      return undefined
    }
  }

  async function placeholdersFor(post: Pick<Post, 'id' | 'text' | 'author' | 'roomId'>, botIds: readonly string[]): Promise<string[]> {
    const created: string[] = []
    if (deps.itemsAutoCreate === false || !botIds.length || post.author.kind !== 'human') return created
    const title = firstNonEmptyLine(post.text, LIMITS.itemTitleMax)
    for (const ownerBotId of new Set(botIds)) {
      try {
        if (table.list().some(row => row.sourcePostId === post.id && row.roomId === post.roomId && row.ownerId === ownerBotId)) continue
        const item = await create({ roomId: post.roomId, sourcePostId: post.id, ownerBotId, title, actor: { kind: 'human' }, mail: false })
        created.push(item.id)
      } catch (error) {
        log('item.placeholderFailed', { postId: post.id, botId: ownerBotId, reason: reasonOf(error) })
      }
    }
    if (created.length) log('item.placeholderCreated', { postId: post.id, n: created.length })
    return created
  }

  // Between the cancel update and delete, even a human reopen or a late dispatch would be lost.
  const deleting = new Set<string>()
  const isDeleting = (id: string) => deleting.has(id)

  async function reclaim(itemId: string): Promise<boolean> {
    let marked = false
    try {
      let skipped: string | undefined
      const row = await withStorageRetry(async () => {
        skipped = undefined
        const updated = await table.update(itemId, current => {
          // An opening question and an active dispatch can both precede their first item event.
          skipped = !current.sourcePostId ? 'manual' : !isOpenItem(current.status) ? 'closed'
            : current.titleSource !== 'first-line' ? 'model' : current.links.length ? 'linked'
            : current.ask || current.events.some(e => e.kind !== 'made' && !isProgress(e)) ? 'touched'
            : deps.openWorkOf(itemId).workers.length ? 'worker' : undefined
          if (skipped) return current
          const next = append(current, 'status', { from: current.status, to: 'canceled' })
          return { ...next, status: 'canceled', closedBy: system, closedAt: next.updatedAt }
        })
        if (!skipped) { marked = true; deleting.add(itemId) }
        return updated
      }, deps.retry)
      if (skipped) {
        log('item.reclaimSkipped', { itemId, reason: skipped })
        if (skipped === 'closed') log('item.summaryApplied', { postId: row.sourcePostId, terminal: true, finish: 'stop' })
        return false
      }
      await withStorageRetry(() => table.delete(itemId), deps.retry)
      log('item.reclaimed', { itemId, postId: row.sourcePostId })
      return true
    } finally {
      if (marked) deleting.delete(itemId)
    }
  }

  async function reclaimPlaceholders(postId: string, ids: readonly string[]) {
    let n = 0
    for (const id of ids) {
      try { if (await reclaim(id)) n++ }
      catch (error) { log('item.reclaimSkipped', { itemId: id, reason: reasonOf(error) }) }
    }
    log('item.placeholderReclaimed', { postId, n, reason: 'reserve-failed' })
  }

  async function applySummary(itemId: string, split: TaskSplit) {
    let partial = false
    let prevTitle: string | undefined
    const row = await update(itemId, current => {
      if (!isOpenItem(current.status) || !current.sourcePostId || current.titleSource !== 'first-line') return current
      partial = current.events.some(e => e.kind === 'edited')
      const { title, description } = split
      if (partial) {
        if (current.description || !description) return current
        return append({ ...current, description, titleSource: 'model' }, 'edited', { description })
      }
      prevTitle = current.title
      const events = current.events.map(e => e.kind === 'made' ? { ...e, data: { ...e.data, title } } : e)
      return append({ ...current, title, description, events, titleSource: 'model' }, 'edited', { title, description, titleSource: 'model' })
    })
    log('item.summaryApplied', { postId: row.sourcePostId, finish: 'stop', partial, terminal: !isOpenItem(row.status) })
    // Propagate the concise model title to any collaborator items created during a fast handoff before summary landed.
    if (prevTitle !== undefined && row.sourcePostId !== undefined && split.title !== prevTitle) {
      const prevClean = stripLeadingMention(prevTitle, row.ownerName) || prevTitle.trim()
      for (const child of table.list()) {
        if (child.id === row.id || child.roomId !== row.roomId || child.sourcePostId !== row.sourcePostId) continue
        if (child.events[0]?.actor.kind !== 'bot') continue
        if (child.title !== prevClean || child.title === split.title) continue
        if (child.events.some(e => e.kind === 'edited' && e.actor.kind !== 'system')) continue
        try {
          await update(child.id, current => {
            if (current.title !== prevClean || current.title === split.title) return current
            if (current.events.some(e => e.kind === 'edited' && e.actor.kind !== 'system')) return current
            const events = current.events.map(e => e.kind === 'made' ? { ...e, data: { ...e.data, title: split.title } } : e)
            return append({ ...current, title: split.title, events }, 'edited', { title: split.title, titleSource: 'model' })
          })
        } catch (error) {
          log('item.summaryPropagateFailed', { itemId: child.id, reason: reasonOf(error) })
        }
      }
    }
  }

  async function link(itemId: string, link: Handoff, actor: ItemActor) {
    let skipped: string | undefined
    await update(itemId, current => {
      skipped = current.status === 'canceled' ? 'closed'
        : current.links.some(l => l.type === link.type && l.ref === link.ref) ? 'duplicate' : undefined
      if (skipped) return current
      return append({ ...current, links: [...current.links, link] }, 'linked', { link }, actor)
    })
    if (skipped) log('item.linkSkipped', { itemId, reason: skipped })
    else log('item.linked', { itemId, type: link.type, toBotId: link.toBotId })
  }

  const summary = createItemSummary(deps, { applySummary, reclaim })
  const syncChains = new Map<string, Promise<void>>()
  const closureChains = new Map<string, Promise<void>>()

  /**
   * Bottom-up hand-off status closure (AM-18): once every turn in a `sourcePostId` chain is quiescent
   * and every outgoing hand-off target of an item reached `done`, cascade `done` upward cleanly.
   */
  async function reconcileHandoffClosure(roomId: string, sourcePostId: string, triggerTurnOpId?: string): Promise<void> {
    if (deps.itemsAutoCreate === false) return
    const key = `${roomId}:${sourcePostId}`
    const prev = closureChains.get(key) ?? Promise.resolve()
    const run = prev.then(async () => {
      try {
        if (hasPendingTurnsInSource(roomId, sourcePostId, undefined, deps)) return
        const groupRows = table.list().filter(r => r.roomId === roomId && r.sourcePostId === sourcePostId)
        const toClose = cascadeHandoffDoneIds(groupRows, deps, isProgress)
        for (const id of toClose) {
          if (hasPendingTurnsInSource(roomId, sourcePostId, undefined, deps)) return
          let closed = false
          await update(id, current => {
            const latestGroup = table.list().filter(r => r.roomId === roomId && r.sourcePostId === sourcePostId)
            if (hasPendingTurnsInSource(roomId, sourcePostId, undefined, deps)) return current
            if (!cascadeHandoffDoneIds(latestGroup, deps, isProgress).has(current.id)) return current
            closed = true
            const data = { from: current.status, to: 'done', ...(triggerTurnOpId ? { turnOpId: triggerTurnOpId } : {}), reason: 'handoff-completed' }
            const next = append(current, 'status', data)
            return { ...next, status: 'done', closedAt: next.updatedAt, closedBy: system }
          })
          if (closed) {
            log('item.status', { itemId: id, status: 'done', ...(triggerTurnOpId ? { turnOpId: triggerTurnOpId } : {}), reason: 'handoff-completed' })
          }
        }
      } catch (error) {
        log('item.closureFailed', { roomId, sourcePostId, reason: reasonOf(error) })
      }
    })
    closureChains.set(key, run)
    try {
      await run
    } finally {
      if (closureChains.get(key) === run) closureChains.delete(key)
    }
  }

  /** Original posts, hand-off turns, and hand-off decline/failure receipts drive their own bound automatic item. */
  async function syncTurn(turn: Turn, reply?: Post) {
    const { trigger, operationId, roomId, botId, state } = turn
    const supported = trigger.kind === 'post' || trigger.kind === 'handoff' || trigger.kind === 'handoff_result' || trigger.kind === 'handoff_failed'
    if (deps.itemsAutoCreate === false || !supported || state === 'reserved') return
    if (state === 'done' && (!turn.handoffEvaluated || turn.handedTo.length)) return
    const declined = trigger.kind === 'handoff' && state === 'done' && (deps.isHandoffDeclined?.(trigger.mailId) ?? false)
    const direct = !declined && state === 'done'
      && reply?.kind === 'message' && reply.roomId === roomId && reply.turnOpId === operationId
      && reply.author.kind === 'bot' && reply.author.botId === botId && reply.text.trim().length > 0
    const to = declined ? 'canceled' : direct ? 'done' : state === 'delivered' ? 'working' : 'waiting'
    const resolveTarget = (): ItemRecord | undefined => {
      if (trigger.kind === 'post') {
        const matches = table.list().filter(r => r.roomId === roomId && r.sourcePostId === trigger.postId && r.ownerId === botId)
        return matches.length === 1 ? matches[0] : undefined
      }
      const bound = boundItemOf(turn, bindingReads())
      if (bound.kind !== 'item') return undefined
      const row = table.get(bound.itemId)
      return row?.sourcePostId ? row : undefined
    }
    const target0 = resolveTarget()
    if (!target0?.sourcePostId) return
    const targetSourcePostId = target0.sourcePostId

    const hasSiblingActive = (itemId: string): boolean => {
      if (!deps.turnsOfRoom) return false
      const reads = bindingReads()
      for (const other of deps.turnsOfRoom(roomId)) {
        if (other.operationId === operationId || other.botId !== botId) continue
        if (other.state !== 'reserved' && other.state !== 'delivered') continue
        const match = boundItemOf(other, reads)
        if (match.kind === 'item' && match.itemId === itemId) return true
      }
      return false
    }

    const write = async () => {
      const item = resolveTarget()
      if (!item) return
      let closedDone = false
      const prev = syncChains.get(item.id) ?? Promise.resolve()
      const run = prev.then(async () => {
        try {
          const closing = to === 'done' || to === 'canceled'
          const eligible = (row: ItemRecord) => {
            if (row.status === to || !isOpenItem(row.status) || row.ask || hasManualLinks(row)) return false
            if (!row.events.every(e => isAutoManagedEvent(e, isProgress))) return false
            if (closing && (deps.hasDispatches?.(row.id) || !closeGuard(row, deps.openWorkOf(row.id)).ok)) return false
            if (to !== 'working' && hasSiblingActive(row.id)) return false
            if (to === 'done' && row.links.some(l => l.type === 'handoff')) {
              if (hasPendingTurnsInSource(roomId, targetSourcePostId, operationId, deps)) return false
              if (!allOutgoingHandoffsSettled(row, deps)) return false
            }
            if (deps.turnOf) {
              const live = deps.turnOf(operationId)
              if (to === 'working' && live !== undefined && live.state !== 'delivered') return false
              if (to === 'waiting' && live !== undefined && (live.state === 'delivered' || live.state === 'reserved' || (live.state === 'done' && (state !== 'done' || live.handedTo.length > 0)))) return false
              if (closing && live !== undefined && (live.state !== 'done' || live.handedTo.length > 0)) return false
            }
            return true
          }
          const current0 = table.get(item.id)
          if (!current0 || !eligible(current0)) return
          const updated = await update(item.id, current => {
            if (!eligible(current)) return current
            const next = append(current, 'status', { from: current.status, to, turnOpId: operationId })
            return { ...next, status: to, ...(closing ? { closedAt: next.updatedAt, closedBy: system } : {}) }
          })
          if (updated.status === to) {
            log('item.status', { itemId: item.id, status: to, turnOpId: operationId })
            if (to === 'done') closedDone = true
          }
        } catch (error) {
          log('item.progressFailed', { turnOpId: operationId, reason: reasonOf(error) })
        }
      })
      syncChains.set(item.id, run)
      try {
        await run
      } finally {
        if (syncChains.get(item.id) === run) syncChains.delete(item.id)
      }
      if (closedDone || (state === 'done' && !declined && table.get(item.id)?.status === 'done')) {
        await reconcileHandoffClosure(roomId, targetSourcePostId, operationId)
      }
    }
    if (direct || declined) return summary.afterSummary(targetSourcePostId, write)
    await write()
  }

  async function recoverPlaceholders(turns: readonly Turn[]) {
    if (deps.itemsAutoCreate === false) return
    const groups = new Map<string, { roomId: string; ids: Set<string> }>()
    for (const { trigger, state, roomId, botId } of turns) {
      if (trigger.kind !== 'post' || (state !== 'delivered' && state !== 'reserved')) continue
      const group = groups.get(trigger.postId) ?? { roomId, ids: new Set<string>() }
      group.ids.add(botId)
      groups.set(trigger.postId, group)
    }
    let n = 0
    for (const [postId, { roomId, ids }] of groups) {
      const post = deps.storage.posts.get(roomId, postId)
      if (!post || post.author.kind !== 'human') continue
      const rows = table.list().filter(row => row.sourcePostId === postId)
      // No address flag is persisted. Use only the running turns for recipients. With no surviving
      // item, rule out implicit all/designated deliveries before creating anything.
      if (!rows.length) {
        const names = [...ids].map(id => ({ id, name: deps.bots.get(id)?.name ?? '', paused: false }))
        const quoted = post.replyTo?.botId
        if (!(quoted && ids.has(quoted) && deps.rooms.get(roomId)?.replyMode !== 'bot')
          && !parseMentions(post.text, names).some(m => m.match === 'member')) continue
      }
      const created = await placeholdersFor(post, [...ids])
      n += created.length
      if (created.length || rows.some(r => r.titleSource === 'first-line' && isOpenItem(r.status))) void summary.summarize(postId)
    }
    // Also recover missing collaborator items for in-flight hand-off turns whose root post has an open auto-item.
    if (deps.turnOf && deps.mailOf) {
      for (const turn of turns) {
        if (turn.trigger.kind !== 'handoff' || (turn.state !== 'delivered' && turn.state !== 'reserved')) continue
        const visited = new Set<string>([turn.operationId])
        let depth = 0
        let current: Turn | undefined = turn
        let fromBotId = turn.botId
        while (current && current.trigger.kind !== 'post') {
          if (current.trigger.kind !== 'handoff' && current.trigger.kind !== 'handoff_result' && current.trigger.kind !== 'handoff_failed') { current = undefined; break }
          if (depth++ >= BINDING_DEPTH_MAX) { current = undefined; break }
          const mail = deps.mailOf(current.trigger.mailId)
          if (!mail) { current = undefined; break }
          const prev = deps.turnOf(mail.srcTurnOpId)
          if (!prev || visited.has(prev.operationId) || prev.roomId !== turn.roomId) { current = undefined; break }
          if (depth === 1) fromBotId = prev.botId
          visited.add(prev.operationId)
          current = prev
        }
        if (!current || current.trigger.kind !== 'post') continue
        const rootPostId = current.trigger.postId
        if (table.list().some(r => r.sourcePostId === rootPostId && r.roomId === turn.roomId && r.ownerId === turn.botId)) continue
        const anchor = table.list().find(r => r.sourcePostId === rootPostId && r.roomId === turn.roomId && r.ownerId === current.botId && isOpenItem(r.status))
          ?? table.list().find(r => r.sourcePostId === rootPostId && r.roomId === turn.roomId && isOpenItem(r.status))
        if (!anchor) continue
        const cleanTitle = stripLeadingMention(anchor.title, deps.bots.get(anchor.ownerId)?.name) || anchor.title.trim()
        if (await ensureHandoffItem({ roomId: turn.roomId, sourcePostId: rootPostId, ownerBotId: turn.botId, title: cleanTitle, fromBotId })) n++
      }
    }
    log('item.recovered', { n })
  }

  const { summarize, stopSummary } = summary
  return { placeholdersFor, ensureHandoffItem, syncTurn, reconcileHandoffClosure, isDeleting, reclaim, reclaimPlaceholders, applySummary, recoverPlaceholders, link, summarize, stopSummary }
}
