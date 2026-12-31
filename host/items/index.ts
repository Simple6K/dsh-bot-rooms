/**
 * host/items (design 3.4 `ItemsFacade`, I6, I7, ADR-8, C10; 4.1 工单唤醒链; F26 / F27 / F32):
 * table `items` (item + append-only events). Event mail marks drive the single pump: owed →
 * `rooms.enqueue(user: wake)` → sent; failures back off 30 / 60 / 120 s and give up after 5.
 * `ask` writes its question card through the executor (`item-ask`), 30 s open timeout, 3 card
 * retries (5 / 15 / 45 s) driven here.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import {
  closeGuard, itemTransition, isOpenItem, nextMailAttempt, owedMail, validateAsk,
  type ItemActor, type ItemQuestion, type ItemStatus, type OpenWork, type Turn,
} from '../../shared/domain/index.ts'
import type { ItemEventInput, ItemsFacade } from '../facade.ts'
import type { BotsFacade, RoomsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { toItem, toItemEvent, type ItemEventRecord, type ItemRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type Sleeper, type RetryOptions } from '../storage/retry.ts'
import { itemCreator } from './create.ts'
import { createPlaceholders } from './placeholder.ts'
import type { TaskSummaryModel } from './summary.ts'

export interface ItemsDeps {
  readonly summary?: TaskSummaryModel | undefined
  readonly itemsAutoCreate?: boolean | undefined
  readonly storage: Pick<Storage, 'items' | 'posts'>
  readonly bots: Pick<BotsFacade, 'get' | 'readSoul'>
  readonly rooms: Pick<RoomsFacade, 'get' | 'enqueue'>
  /** Live worker state of an item's dispatch links (I6 close guard reads dispatches, not cached links). */
  readonly openWorkOf: (itemId: string) => OpenWork
  readonly hasDispatches?: ((itemId: string) => boolean) | undefined
  readonly turnOf?: ((operationId: string) => Turn | undefined) | undefined
  readonly mailOf?: ((mailId: string) => { readonly srcTurnOpId: string } | undefined) | undefined
  readonly isHandoffDeclined?: ((mailId: string) => boolean) | undefined
  readonly turnsOfRoom?: ((roomId: string) => readonly Turn[]) | undefined
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  readonly now?: (() => number) | undefined
  readonly sleep?: Sleeper | undefined
  readonly retry?: RetryOptions | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface ItemsModule extends ItemsFacade, ReturnType<typeof createPlaceholders> {
  recordOf(itemId: string): ItemRecord | undefined
  /** Executor, after the question card post landed (`item-ask`). */
  attachQuestion(itemId: string, postId: string): Promise<void>
  /** The questions of an open ask (for the card) — undefined when none. */
  questionsOf(itemId: string): readonly ItemQuestion[] | undefined
  /** One pump round: posts every due owed mail (≤ 50); returns how many were posted. */
  pumpOnce(): Promise<number>
  /**
   * `markOwed` with its result: true when the mail gave up (`failed`) and its system post (the one
   * that carries the 「重发」 button) was requested on the room's system queue. `postText` replaces
   * the generic give-up notice when the caller knows the real reason (F32).
   */
  owe(itemId: string, eventId: string, mail: Parameters<ItemsFacade['markOwed']>[2], postText?: string): Promise<boolean>
  /**
   * F26 「重发」: a mail the pump gave up on is owed again from attempt 0 and the pump is kicked, so
   * one click buys one more bounded round (≤ `mailRetryMax`). Only a `failed` mail of an item whose
   * owner is still in the room qualifies; anything else is refused, never silently re-owed.
   */
  resend(itemId: string, eventId: string): Promise<void>
  /** 30 s timer + an immediate signal after each append. */
  start(): void
  stop(): void
  /** 5.3: re-run an `opening` ask older than 30 s; post owed mails. */
  recover(): Promise<void>
  /** 4.1 wake turn body facts for `turns`. */
  wakeInfo(eventId: string): { readonly itemTitle: string; readonly itemStatus: ItemStatus; readonly note: string; readonly itemId: string } | undefined
  /** Immediate pump signal after an append (the timer alone adds up to 30 s). */
  kick(): void
  /**
   * Design 002 startup step 0: deletes every item whose `roomId` is not in the set (its events go with
   * the record). Returns the number of records deleted. Only `has` is read, when a record is judged
   * (the startup sweep passes a live view of the `rooms` table).
   */
  purgeOrphans(roomIds: Pick<ReadonlySet<string>, 'has'>): Promise<number>
}

export function createItems(deps: ItemsDeps): ItemsModule {
  const table = deps.storage.items
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) }))
  const retry: RetryOptions = { sleep: deps.sleep }
  const log = deps.log ?? (() => undefined)
  let timer: ReturnType<typeof setInterval> | undefined
  let running = false
  let pumping = false
  let again = false

  const recordOf = (itemId: string): ItemRecord | undefined => table.get(itemId)
  const requireRecord = (itemId: string): ItemRecord => {
    const record = recordOf(itemId)
    if (record === undefined) throw new BotRoomsError('ItemNotFound', itemId)
    return record
  }

  const assertRetained = (id: string) => {
    if (placeholders.isDeleting(id)) throw new BotRoomsError('ItemClosed', id)
  }

  /** I7: a bot may only touch its own open item; anything else is closed to bots. */
  const assertOpenFor = (record: ItemRecord, actor: ItemActor): void => {
    assertRetained(record.id)
    const verdict = itemTransition(record.status, record.status, actor, record)
    if (!verdict.ok) throw new BotRoomsError(codeOf(verdict.code), `${record.id} is ${record.status}`)
  }

  const patchEvent = (events: readonly ItemEventRecord[], eventId: string, mail: ItemEventRecord['mail']): ItemEventRecord[] =>
    events.map((event) => (event.id === eventId ? { ...event, mail } : event))

  /** `ItemTransition` codes the error table does not name (design I6 `InvalidTransition`). */
  const codeOf = (code: string): BotRoomsError['code'] => (code === 'InvalidTransition' ? 'invalidRequest' : code as BotRoomsError['code'])

  /** `notice` marks the system posts that offer the 「重发」 button (F26); the kind, not the prose, selects it. */
  async function systemPost(roomId: string, text: string, notice?: Extract<RoomCommand, { type: 'system-post' }>['notice']): Promise<void> {
    await deps.enqueueSystem(roomId, { type: 'system-post', roomId, text, ...(notice === undefined ? {} : { notice }) }).catch((error: unknown) => {
      console.error(`bot-rooms.items: system post failed: ${String(error)}`)
    })
  }

  async function runPump(): Promise<number> {
    let posted = 0
    const at = now()
    for (const item of table.list()) {
      if (posted >= LIMITS.itemsPumpBatchMax) break
      const room = deps.rooms.get(item.roomId)
      for (const event of item.events) {
        if (posted >= LIMITS.itemsPumpBatchMax) break
        if (event.mail === null || event.mail.state !== 'owed' || (event.mail.nextAt ?? 0) > at) continue
        if (room === undefined) {
          await markOwed(item.id, event.id, 'failed')
          continue
        }
        try {
          const outcome = await deps.rooms.enqueue({ type: 'wake', roomId: item.roomId, itemId: item.id, eventId: event.id, botId: item.ownerId }, 'user') as { readonly sent?: boolean } | undefined
          // F32: the wake handler settled the mail itself (owner gone) → `sent: false`; its mark stays.
          if (outcome?.sent === false) continue
          await markSent(item.id, event.id)
          posted += 1
          log('mail.sent', { itemId: item.id, eventId: event.id })
        } catch (error) {
          // F26: the queue is full (or the room refused) → back off, give up after 5 attempts.
          if (!(error instanceof BotRoomsError)) throw error
          const current = recordOf(item.id)?.events.find((entry) => entry.id === event.id)?.mail
          // The handler may have given the mail up already (F32): its verdict stands, the backoff never overwrites it.
          if (current === null || current === undefined || current.state !== 'owed') continue
          const next = nextMailAttempt({ state: 'owed', attempts: current.attempts, nextAt: current.nextAt }, now())
          await markOwed(item.id, event.id, next.state === 'failed' ? 'failed' : { attempts: next.attempts, nextAt: next.nextAt ?? now() })
        }
      }
    }
    return posted
  }

  /** enqueue succeeded → `sent` (design 4.1 工单唤醒链); only a mail still `owed` becomes `sent`. */
  async function markSent(itemId: string, eventId: string): Promise<void> {
    const record = requireRecord(itemId)
    const event = record.events.find((entry) => entry.id === eventId)
    const mail = event?.mail
    if (mail === null || mail === undefined || mail.state !== 'owed') {
      log('mail.sentSkipped', { itemId, eventId, state: mail === null ? 'unmailed' : mail?.state })
      return
    }
    await withStorageRetry(() => table.update(itemId, (current) => ({
      ...current, events: patchEvent(current.events, eventId, { state: 'sent', attempts: mail.attempts }), updatedAt: now(),
    })), retry)
  }

  async function markOwed(itemId: string, eventId: string, mail: Parameters<ItemsFacade['markOwed']>[2], postText?: string): Promise<boolean> {
    requireRecord(itemId)
    const next: ItemEventRecord['mail'] = mail === 'failed'
      ? { state: 'failed', attempts: LIMITS.mailRetryMax }
      : { state: 'owed', attempts: mail.attempts, ...(mail.nextAt === undefined ? {} : { nextAt: mail.nextAt }) }
    const updated = await withStorageRetry(() => table.update(itemId, (current) => ({
      ...current, events: patchEvent(current.events, eventId, next), updatedAt: now(),
    })), retry)
    const event = updated.events.find((entry) => entry.id === eventId)
    if (event === undefined) throw new BotRoomsError('InternalError', `${itemId} has no event ${eventId}`)
    if (next.state === 'failed') {
      log('mail.failed', { itemId, eventId })
      // Requested, never awaited: the wake handler gives a mail up from *inside* the room executor (F32), and
      // only that executor can run the system-post command — awaiting it here deadlocks the room (I18).
      void systemPost(updated.roomId, postText ?? `工单 #${String(updated.number)} 的事件唤醒已重试 ${String(LIMITS.mailRetryMax)} 次仍失败，请手动「重发」或重新 @ 成员`, { kind: 'mail-failed', itemId, eventId })
      return true
    }
    return false
  }

  const placeholders = createPlaceholders(deps, input => module.create(input))
  const module: ItemsModule = {
    ...placeholders,
    autoCreate: deps.itemsAutoCreate !== false,
    itemIdOfEvent: id => module.wakeInfo(id)?.itemId,
    recordOf,
    owe: markOwed,
    kick: () => {
      if (!running) return
      void module.pumpOnce().catch((error: unknown) => { if (running) console.error(`bot-rooms.items: pump failed: ${String(error)}`) })
    },
    get: (itemId) => {
      const record = recordOf(itemId)
      return record === undefined ? undefined : toItem(record)
    },
    list: (roomId) => table.list().filter((record) => roomId === undefined || record.roomId === roomId).map(toItem),
    events: (itemId) => requireRecord(itemId).events.map(toItemEvent),

    create: itemCreator(deps, () => module.kick()),

    async append(itemId, event: ItemEventInput, actor) {
      const record = requireRecord(itemId)
      assertOpenFor(record, actor)
      const at = now()
      const stored: ItemEventRecord = {
        id: newId('evt'), kind: event.kind, actor, data: { ...event.data }, at, mail: event.mail ? owedMail(at) : null,
      }
      const updated = await withStorageRetry(() => table.update(itemId, (current) => {
        assertOpenFor(current, actor)
        return {
          ...current, events: [...current.events, stored], version: current.version + 1, lastEventId: stored.id, updatedAt: at,
        }
      }), retry)
      if (event.mail) module.kick()
      return toItem(updated)
    },

    async transition(itemId, to, actor, note, force) {
      const record = requireRecord(itemId)
      const verdict = itemTransition(record.status, to, actor, record)
      if (!verdict.ok) throw new BotRoomsError(codeOf(verdict.code), `${itemId} ${record.status} → ${to}`)
      const closing = !isOpenItem(to)
      const assertCanClose = (row: ItemRecord) => {
        assertRetained(itemId)
        if (!closing || force === true) return
        const guard = closeGuard(row, deps.openWorkOf(itemId))
        if (!guard.ok) throw new BotRoomsError(guard.code, guard.blockers.join(', '))
      }
      assertCanClose(record)
      const at = now()
      const mail = (actor.kind === 'bot' && actor.botId === record.ownerId) || (actor.kind === 'human' && to === 'canceled' && record.sourcePostId !== undefined) ? null : owedMail(at)
      const stored: ItemEventRecord = {
        id: newId('evt'), kind: 'status', actor, data: { from: record.status, to, ...(note === undefined ? {} : { note }) }, at, mail,
      }
      const updated = await withStorageRetry(() => table.update(itemId, (current) => {
        const check = itemTransition(current.status, to, actor, current)
        if (!check.ok) throw new BotRoomsError(codeOf(check.code), itemId)
        assertCanClose(current)
        stored.data.from = current.status
        return {
          ...current,
          status: to,
          events: [...current.events, stored],
          version: current.version + 1,
          lastEventId: stored.id,
          updatedAt: at,
          ...(closing ? { closedAt: at, closedBy: actor } : {}),
        }
      }), retry)
      log('item.status', { itemId, status: to })
      // F27: a closed item's open question card expires (an answered one is already terminal).
      if (closing && updated.questionPostId !== undefined && deps.storage.posts.get(updated.roomId, updated.questionPostId)?.card?.state === 'open') {
        void deps.enqueueSystem(updated.roomId, { type: 'card-patch', roomId: updated.roomId, postId: updated.questionPostId as string, patch: { state: 'expired' } })
          .catch((error: unknown) => { console.error(`bot-rooms.items: expiring question card failed: ${String(error)}`) })
      }
      if (mail !== null) module.kick()
      if (to === 'done' && updated.sourcePostId !== undefined) await placeholders.reconcileHandoffClosure(updated.roomId, updated.sourcePostId)
      return toItem(updated)
    },

    detail: (itemId) => {
      const record = recordOf(itemId)
      return record === undefined
        ? undefined
        : {
            item: toItem(record), number: record.number, description: record.description ?? undefined, doneMeans: record.doneMeans ?? undefined,
            closedBy: record.closedBy ?? undefined, events: record.events.map(toItemEvent),
          }
    },

    async edit(itemId, patch, actor) {
      const record = requireRecord(itemId)
      assertOpenFor(record, actor)
      const text: Record<string, string> = {}
      if (patch.title !== undefined) {
        if (patch.title.trim().length === 0 || patch.title.length > LIMITS.itemTitleMax) throw new BotRoomsError('invalidRequest', `title must be 1..${LIMITS.itemTitleMax} characters`)
        text.title = patch.title.trim()
      }
      if (patch.description !== undefined) {
        if (patch.description.length > LIMITS.itemDescriptionMax) throw new BotRoomsError('invalidRequest', `description must be at most ${LIMITS.itemDescriptionMax} characters`)
        text.description = patch.description
      }
      if (patch.doneMeans !== undefined) text.doneMeans = patch.doneMeans
      if (patch.addLink === undefined && Object.keys(text).length === 0) throw new BotRoomsError('invalidRequest', 'edit carries no change')
      const at = now()
      const added: ItemEventRecord[] = []
      if (Object.keys(text).length > 0) added.push({ id: newId('evt'), kind: 'edited', actor, data: { ...text }, at, mail: null })
      if (patch.addLink !== undefined) added.push({ id: newId('evt'), kind: 'linked', actor, data: { link: { ...patch.addLink } }, at, mail: null })
      const updated = await withStorageRetry(() => table.update(itemId, (current) => {
        assertOpenFor(current, actor)
        return {
          ...current,
          ...text,
          ...(patch.addLink === undefined ? {} : { links: [...current.links, patch.addLink] }),
          events: [...current.events, ...added],
          version: current.version + added.length,
          lastEventId: added.at(-1)?.id ?? current.lastEventId,
          updatedAt: at,
        }
      }), retry)
      return toItem(updated)
    },

    async ask(itemId, questions, actor) {
      const record = requireRecord(itemId)
      assertOpenFor(record, actor)
      const validation = validateAsk(questions)
      if (!validation.ok) throw new BotRoomsError('invalidRequest', validation.message)
      const normalized = questions.map((question) => ({
        prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended,
      }))
      await withStorageRetry(() => table.update(itemId, (current) => {
        assertOpenFor(current, actor)
        return {
          ...current, ask: { state: 'opening', questions: normalized }, updatedAt: now(),
        }
      }), retry)
      return writeQuestionCard(itemId, record.roomId, record.number, normalized)
    },

    async answer(itemId, answers, _actor) {
      const record = requireRecord(itemId)
      if (record.ask?.state !== 'open') throw new BotRoomsError('AskClosed', `${itemId}: ${record.ask?.state ?? 'no ask'}`)
      // The executor patches the card and appends the mailed event; the item only records the time.
      void answers
      await withStorageRetry(() => table.update(itemId, (current) => ({ ...current, updatedAt: now() })), retry)
    },

    async attachQuestion(itemId, postId) {
      const updated = await withStorageRetry(() => table.update(itemId, (current) => ({
        ...current, ask: { state: 'open', questionPostId: postId, questions: current.ask?.questions }, questionPostId: postId, updatedAt: now(),
      })), retry)
      // C10: a card write that timed out may land later than the retry that succeeded; that stray card
      // belongs to no ask any more and is cancelled, never left `open` with nothing to answer.
      for (const post of deps.storage.posts.all(updated.roomId)) {
        if (post.id === postId || post.itemId !== itemId || post.card?.type !== 'question' || post.card.state !== 'open') continue
        void deps.enqueueSystem(updated.roomId, { type: 'card-patch', roomId: updated.roomId, postId: post.id, patch: { state: 'cancelled' } })
          .catch((error: unknown) => { console.error(`bot-rooms.items: cancelling a stray question card ${post.id} failed: ${String(error)}`) })
      }
    },

    questionsOf: (itemId) => recordOf(itemId)?.ask?.questions?.map((question) => ({
      prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended,
    })),

    markOwed: async (itemId, eventId, mail) => {
      await markOwed(itemId, eventId, mail)
    },

    async resend(itemId, eventId) {
      const record = requireRecord(itemId)
      const event = record.events.find((entry) => entry.id === eventId)
      if (event === undefined) throw new BotRoomsError('invalidRequest', `${itemId} has no event ${eventId}`)
      if (event.mail?.state !== 'failed') throw new BotRoomsError('invalidRequest', `${itemId} ${eventId} is ${event.mail?.state ?? 'unmailed'}; only a failed wake can be resent`)
      const room = deps.rooms.get(record.roomId)
      if (room === undefined) throw new BotRoomsError('RoomNotFound', record.roomId)
      if (!room.memberIds.includes(record.ownerId)) throw new BotRoomsError('NotMember', `${record.ownerId} left ${record.roomId}; add the member again before resending`)
      await markOwed(itemId, eventId, { attempts: 0, nextAt: now() })
      log('mail.resent', { itemId, eventId })
      module.kick()
    },

    async pumpOnce() {
      if (pumping) {
        again = true
        return 0
      }
      pumping = true
      try {
        let posted = await runPump()
        while (again) {
          again = false
          posted += await runPump()
        }
        return posted
      } finally {
        pumping = false
      }
    },

    start() {
      if (timer !== undefined) return
      running = true
      timer = setInterval(() => { module.kick() }, 30_000)
      timer.unref?.()
    },
    stop() {
      placeholders.stopSummary()
      running = false
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },

    async recover() {
      const at = now()
      for (const record of table.list()) {
        // 5.3: an `opening` ask older than its open timeout was interrupted; its card is written through the
        // same bounded retry loop as a live ask (C10), not a single best-effort post.
        if (record.ask?.state === 'opening' && record.ask.questions !== undefined && at - record.updatedAt >= LIMITS.askOpenTimeoutMs) {
          void writeQuestionCard(record.id, record.roomId, record.number, record.ask.questions)
            .catch((error: unknown) => { console.error(`bot-rooms.items: re-running ask card failed: ${String(error)}`) })
        }
      }
      await module.pumpOnce()
    },

    wakeInfo(eventId) {
      for (const record of table.list()) {
        const event = record.events.find((entry) => entry.id === eventId)
        if (event === undefined) continue
        const data = event.data
        return {
          itemTitle: record.title,
          itemStatus: record.status,
          itemId: record.id,
          // A human answer (design 1.5 ask row) reaches the owner's turn body as the answers themselves.
          note: typeof data.note === 'string'
            ? data.note
            : answerNoteOf(data) ?? (typeof data.to === 'string' ? `status → ${data.to}` : event.kind),
        }
      }
      return undefined
    },

    async purgeOrphans(roomIds) {
      let purged = 0
      for (const record of table.list()) {
        if (roomIds.has(record.roomId)) continue
        await withStorageRetry(() => table.delete(record.id), retry)
        purged += 1
        log('item.purged', { itemId: record.id, roomId: record.roomId })
      }
      return purged
    },
  }

  /**
   * C10: the question card goes through the executor with a 30 s open timeout and 3 card retries
   * (5 / 15 / 45 s); when every try failed the ask is `failed` and the room sees a system post.
   */
  async function writeQuestionCard(itemId: string, roomId: string, number: number, questions: readonly (Pick<ItemQuestion, 'prompt' | 'options'> & { readonly multi?: boolean | undefined; readonly recommended?: number | undefined })[]): Promise<string> {
    const normalized = questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended }))
    const delays = LIMITS.askWriteRetryDelaysMs
    for (let attempt = 0; ; attempt += 1) {
      try {
        const postId = await withTimeout(deps.enqueueSystem(roomId, { type: 'item-ask', roomId, itemId, questions: normalized }), LIMITS.askOpenTimeoutMs)
        await module.attachQuestion(itemId, String(postId))
        return String(postId)
      } catch (error) {
        if (attempt >= delays.length) {
          await withStorageRetry(() => table.update(itemId, (current) => ({ ...current, ask: { state: 'failed' }, updatedAt: now() })), retry)
          await systemPost(roomId, `工单 #${String(number)} 的提问卡写入失败：${String(error)}`)
          throw new BotRoomsError('InternalError', `ask card not written: ${String(error)}`)
        }
        log('ask.retry', { itemId, attempt: attempt + 1, reason: String(error) })
        await sleep(delays[attempt] ?? delays[delays.length - 1] ?? 0)
      }
    }
  }

  return module
}

/**
 * The note a human answer leaves on the item's `commented` event (and so in the owner's wake body):
 * the answer entries as the card submitted them — a label, or `prompt → labels` with several questions.
 */
export function answerNote(answers: readonly string[]): string {
  return `人已回答：${answers.join('；')}`
}

function answerNoteOf(data: Readonly<Record<string, unknown>>): string | undefined {
  return Array.isArray(data.answers) && data.answers.every((entry) => typeof entry === 'string')
    ? answerNote(data.answers as readonly string[])
    : undefined
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout after ${String(ms)} ms`)), ms)
    timer.unref?.()
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}
