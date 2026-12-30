import { closeGuard, firstNonEmptyLine, isOpenItem, parseMentions, type ItemActor, type ItemLink, type Post, type TaskSplit, type Turn } from '../../shared/domain/index.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { ItemsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import type { ItemRecord, ItemEventRecord } from '../storage/index.ts'
import { withStorageRetry } from '../storage/retry.ts'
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
    const row = await update(itemId, current => {
      if (!isOpenItem(current.status) || !current.sourcePostId || current.titleSource !== 'first-line') return current
      partial = current.events.some(e => e.kind === 'edited')
      const { title, description } = split
      if (partial) {
        if (current.description || !description) return current
        return append({ ...current, description, titleSource: 'model' }, 'edited', { description })
      }
      const events = current.events.map(e => e.kind === 'made' ? { ...e, data: { ...e.data, title } } : e)
      return append({ ...current, title, description, events, titleSource: 'model' }, 'edited', { title, description, titleSource: 'model' })
    })
    log('item.summaryApplied', { postId: row.sourcePostId, finish: 'stop', partial, terminal: !isOpenItem(row.status) })
  }

  async function link(itemId: string, link: Handoff, actor: ItemActor) {
    let skipped: string | undefined
    await update(itemId, current => {
      skipped = !isOpenItem(current.status) ? 'closed'
        : current.links.some(l => l.type === link.type && l.ref === link.ref) ? 'duplicate' : undefined
      if (skipped) return current
      return append({ ...current, links: [...current.links, link] }, 'linked', { link }, actor)
    })
    if (skipped) log('item.linkSkipped', { itemId, reason: skipped })
    else log('item.linked', { itemId, type: link.type, toBotId: link.toBotId })
  }

  const summary = createItemSummary(deps, { applySummary, reclaim })
  const syncChains = new Map<string, Promise<void>>()

  /** Only the original human post can drive its own automatic item. A wake or a fork of another post cannot. */
  async function syncTurn(turn: Turn, reply?: Post) {
    const { trigger, operationId, roomId, botId, state } = turn
    if (deps.itemsAutoCreate === false || trigger.kind !== 'post' || state === 'reserved') return
    const { postId } = trigger
    if (state === 'done' && (!turn.handoffEvaluated || turn.handedTo.length)) return
    const direct = state === 'done'
      && reply?.kind === 'message' && reply.roomId === roomId && reply.turnOpId === operationId
      && reply.author.kind === 'bot' && reply.author.botId === botId && reply.text.trim().length > 0
    const to = direct ? 'done' : state === 'delivered' ? 'working' : 'waiting'

    const write = async () => {
      const matches = table.list().filter(r => r.roomId === roomId && r.sourcePostId === postId && r.ownerId === botId)
      const item = matches[0]
      if (!item || matches.length !== 1) return
      const prev = syncChains.get(item.id) ?? Promise.resolve()
      const run = prev.then(async () => {
        try {
          const eligible = (row: ItemRecord) => {
            if (row.status === to || !isOpenItem(row.status) || row.ask || row.links.length) return false
            if (!row.events.every(e => e.kind === 'made' || isProgress(e) || (e.kind === 'edited' && e.actor.kind === 'system'))) return false
            if (to === 'done' && (deps.hasDispatches?.(row.id) || !closeGuard(row, deps.openWorkOf(row.id)).ok)) return false
            if (deps.turnOf) {
              const live = deps.turnOf(operationId)
              if (to === 'working' && live !== undefined && live.state !== 'delivered') return false
              if (to === 'waiting' && live !== undefined && (live.state === 'delivered' || live.state === 'reserved' || (live.state === 'done' && (state !== 'done' || live.handedTo.length > 0)))) return false
              if (to === 'done' && live !== undefined && (live.state !== 'done' || live.handedTo.length > 0)) return false
            }
            return true
          }
          const current0 = table.get(item.id)
          if (!current0 || !eligible(current0)) return
          const updated = await update(item.id, current => {
            if (!eligible(current)) return current
            const next = append(current, 'status', { from: current.status, to, turnOpId: operationId })
            return { ...next, status: to, ...(to === 'done' ? { closedAt: next.updatedAt, closedBy: system } : {}) }
          })
          if (updated.status === to) log('item.status', { itemId: item.id, status: to, turnOpId: operationId })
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
    }
    if (direct) return summary.afterSummary(postId, write)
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
    log('item.recovered', { n })
  }

  const { summarize, stopSummary } = summary
  return { placeholdersFor, syncTurn, isDeleting, reclaim, reclaimPlaceholders, applySummary, recoverPlaceholders, link, summarize, stopSummary }
}
