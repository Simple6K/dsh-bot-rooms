/**
 * Bot-scope tools (design 2.2 `host/tools`, 3.4 contract rows, I7, I13, C13): registered into a bot's
 * agent scope with `botId` bound in a closure (3.4 `ToolContext.botId` — no tool takes a bot id as
 * an argument). Every `execute` goes through the Facade only; a `BotRoomsError` becomes the
 * model-readable `ToolFailure` (errors.ts). A room is resolved from the bot's delivered turn, so a
 * tool call inside a turn lands in the room that woke the bot.
 */
import { adoptBoundItemOnAdd, bindingOf } from '../items/binding.ts'
import { ITEM_STATUSES } from '../../shared/protocol/enums.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { FOLLOW_UP_MODES, roundOf } from '../../shared/domain/dispatch-lineage.ts'
import type { ItemLink, ItemQuestion } from '../../shared/domain/types.ts'
import type { Facade } from '../facade.ts'
import {
  arr, bool, closed, defineTool, enumeration, int, json, obj, req, str,
  type ToolDefinition,
} from './define.ts'
import { ToolFailure, toolFailureOf } from './errors.ts'
import { TOOL_NAMES } from './names.ts'

export interface BotToolContext {
  readonly botId: string
  readonly facade: Facade
  /** dsh session behind the scope; keys the memory write so a repeated call id never collides across sessions. */
  readonly sessionId: string | undefined
  /**
   * The room the session belongs to (design 003 N5: one session per bot per room): a tool call inside a
   * turn lands there without guessing from the turns. Absent for a scope opened before rooms were bound.
   */
  readonly roomId?: string | undefined
  readonly turnOpIdOf?: (() => string | undefined) | undefined
  readonly now?: (() => number) | undefined
  readonly log: (event: string, data: Record<string, unknown>) => void
}

/** Limits the design leaves to the tool surface (Orca `BOT_ITEM_LIMITS`, design 1.3 / 3.4 rows). */
export const TOOL_LIMITS = {
  /** Orca `doneMeans` 2 000. */
  doneMeansMax: 2_000,
  commentMax: LIMITS.itemTextMax,
  /** Orca `wait` 200: one progress line. */
  stepMax: 200,
  /** Orca hand-off excerpt / decline reason. */
  reasonMax: 500,
  taskMax: LIMITS.itemTextMax,
  /** Absolute path of a repository. */
  pathMax: 4_096,
  shellDefaultTimeoutMs: 120_000,
  shellMaxTimeoutMs: 600_000,
  shellOutputMax: LIMITS.itemTextMax,
} as const

export const actorOf = (botId: string): { readonly kind: 'bot'; readonly botId: string } => ({ kind: 'bot', botId })

/** Rejects when `signal` aborts first; the Facade call itself keeps running (memory writes are idempotent per op key). */
export function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ToolFailure('Aborted', 'the call was cancelled'))
    // The body's promise is always observed, so an abort never leaves its rejection unhandled.
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Runs one Facade call: unexpected throws are logged (never swallowed) and every failure becomes a `ToolFailure`. */
export async function runTool<T>(log: BotToolContext['log'], signal: AbortSignal, body: () => Promise<T>): Promise<T> {
  try {
    return await withAbort(body(), signal)
  } catch (error) {
    if (!(error instanceof ToolFailure) && !(error instanceof BotRoomsError)) log('tools.failed', { reason: String(error) })
    throw toolFailureOf(error)
  }
}

const text = (value: unknown, name: string, max: number): string => {
  if (typeof value !== 'string' || value.trim().length === 0) throw new ToolFailure('InvalidArguments', `${name} must be a non-empty string`)
  if (value.length > max) throw new ToolFailure('InvalidArguments', `${name} must be at most ${String(max)} characters (got ${String(value.length)})`)
  return value
}

const optionalText = (value: string | undefined, name: string, max: number): string | undefined =>
  value === undefined ? undefined : text(value, name, max)

/* ---------- parameter building blocks ---------- */

const followingItem = str('Work item id. Omit it when exactly one work item follows your turn.')
function resolveItemId(ctx: BotToolContext, requested?: string): string {
  if (requested !== undefined) return requested
  const binding = bindingOf(ctx.facade, ctx.botId, ctx.roomId, ctx.turnOpIdOf?.(), ctx.log)
  if (binding.kind === 'item') return binding.itemId
  throw new ToolFailure('ItemRequired', binding.kind === 'ambiguous'
    ? `Several work items follow your turns; pass item_id: ${binding.itemIds.join(', ')}`
    : 'No work item follows this turn; pass item_id.')
}

const itemId = req(str('Work item id, as returned by item_add / item_list / item_show.'))
const roomIdParam = str('Room id. Omit it inside a turn (the room that woke you); pass it only when you sit in several rooms and no turn names one.')
const statusParam = enumeration(ITEM_STATUSES, 'Work item status: planned, working, waiting (blocked on something), needs_you (needs the human), done, canceled.')

/** The room of the bot's delivered turn, if any (I2 per (bot, room): several when the bot answers several rooms at once). */
function currentRoomId(ctx: BotToolContext): string | undefined {
  const delivered = ctx.facade.turns.list().filter((turn) => turn.botId === ctx.botId && turn.state === 'delivered')
  // Design 003 N5: with a turn in more than one room the turn does not name one — the scope's own room does (checked first by `resolveRoom`).
  return delivered.length === 1 ? delivered[0]?.roomId : undefined
}

/** Explicit `room_id` (must be a room the bot sits in), else the scope's room, else the turn's room, else the only room the bot is in. */
export function resolveRoom(ctx: BotToolContext, requested: string | undefined): string {
  if (requested !== undefined) {
    const room = ctx.facade.rooms.get(requested)
    if (room === undefined) throw new BotRoomsError('RoomNotFound', requested)
    if (!room.memberIds.includes(ctx.botId)) throw new BotRoomsError('NotMember', requested)
    return room.id
  }
  const scope = ctx.roomId
  if (scope !== undefined) {
    if (ctx.facade.rooms.get(scope)?.memberIds.includes(ctx.botId) === true) return scope
  }
  const current = currentRoomId(ctx)
  if (current !== undefined) return current
  const memberships = ctx.facade.rooms.list().filter((room) => room.memberIds.includes(ctx.botId))
  if (memberships.length === 1) return memberships[0]!.id
  throw new ToolFailure('RoomRequired', 'Pass room_id: no turn names a room and you are not in exactly one room.')
}

/**
 * The mail of the bot's delivered hand-off turn. Design 011 rewrote I2: a trunk and a fork can both be delivered, so
 * two hand-off turns are possible — then the model must name the mail (like `resolveDispatch` asks for `dispatch_id`),
 * since an external CLI's tool call carries no line (W-4).
 */
export function pendingHandoffId(ctx: BotToolContext): string {
  const mails = ctx.facade.turns.list().flatMap((turn) => (turn.botId === ctx.botId && turn.state === 'delivered' && turn.trigger.kind === 'handoff' ? [turn.trigger.mailId] : []))
  const [only, ...others] = mails
  if (others.length > 0) {
    throw new ToolFailure('AmbiguousPendingHandoff', `Several of your turns have a hand-off to answer; pass handoff_id: ${mails.join(', ')}`)
  }
  if (only === undefined) {
    throw new ToolFailure('NoPendingHandoff', 'Your current turn has no hand-off to answer; pass handoff_id.')
  }
  return only
}

/* ---------- dispatch progress (shared with the worker scope) ---------- */

export const progressParameters = { step: req(str(`One progress line (≤ ${String(TOOL_LIMITS.stepMax)} characters) appended to the worker's progress card.`)) } as const

/** A dispatch of this bot by id, or its only running one; errors name the running ids. */
export function resolveDispatch(ctx: BotToolContext, requested: string | undefined): string {
  if (requested !== undefined) {
    const dispatch = ctx.facade.dispatch.get(requested)
    // Another bot's dispatch reads as unknown: ids are not confirmed to non-owners.
    if (dispatch === undefined || dispatch.botId !== ctx.botId) throw new BotRoomsError('UnknownDispatch', requested)
    return dispatch.id
  }
  const running = ctx.facade.dispatch.list(ctx.botId).filter((dispatch) => dispatch.state === 'running')
  if (running.length === 1) return running[0]!.id
  if (running.length === 0) throw new ToolFailure('NoRunningWorker', 'You have no running worker; start one with bot-rooms_dispatch or pass dispatch_id.')
  throw new ToolFailure('AmbiguousDispatch', `Several workers are running; pass dispatch_id: ${running.map((dispatch) => dispatch.id).join(', ')}`)
}

export async function reportProgress(ctx: BotToolContext, dispatchId: string, step: string): Promise<void> {
  await ctx.facade.dispatch.progress(dispatchId, { at: (ctx.now ?? (() => Date.now()))(), text: text(step, 'step', TOOL_LIMITS.stepMax) })
}

const progressOutput = closed({ ok: req(bool()), dispatch_id: req(str()) })

/* ---------- item links ---------- */

function linkOf(ctx: BotToolContext, type: string, ref: string): Exclude<ItemLink, { type: 'handoff' }> {
  const safe = text(ref, 'ref', LIMITS.itemTextMax)
  switch (type) {
    case 'dispatch': {
      const dispatch = ctx.facade.dispatch.get(safe)
      // Orca assertBotItemAttach: a bot links only dispatches it started itself.
      if (dispatch === undefined || dispatch.botId !== ctx.botId) throw new BotRoomsError('UnknownDispatch', safe)
      const state = dispatch.state === 'running' ? 'working' : dispatch.state === 'succeeded' ? 'completed' : dispatch.state === 'failed' ? 'failed' : 'unknown'
      return { type: 'dispatch', ref: dispatch.id, state }
    }
    case 'pr': return { type: 'pr', ref: safe }
    case 'url': return { type: 'url', ref: safe }
    case 'file': return { type: 'file', ref: safe }
    default: throw new ToolFailure('InvalidArguments', 'type must be one of dispatch, pr, url, file')
  }
}

const itemSummary = closed({
  item_id: req(str()), room_id: req(str()), owner_id: req(str()), title: req(str()), status: req(str()), version: req(int()),
})

const itemSummaryOf = (item: { readonly id: string; readonly roomId: string; readonly ownerId: string; readonly title: string; readonly status: string; readonly version: number }) =>
  ({ item_id: item.id, room_id: item.roomId, owner_id: item.ownerId, title: item.title, status: item.status, version: item.version })

/* ---------- bot scope ---------- */

export function createBotTools(ctx: BotToolContext): ToolDefinition[] {
  const { facade } = ctx
  const bot = actorOf(ctx.botId)
  const run = (signal: AbortSignal, body: () => Promise<unknown>) => runTool(ctx.log, signal, body)

  return [
    defineTool({
      name: TOOL_NAMES.memoryWrite,
      description: `Append a short note to your persistent memory (MEMORY.md). It is read before your next turn and injected when it changed. One delta per call, ≤ ${String(LIMITS.memoryDeltaMax)} characters; write only what is worth remembering later.`,
      parameters: { delta: req(str('The note to remember, in plain text.')) },
      output: closed({ ok: req(bool()), memory_op: req(str()) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const delta = text(args.delta, 'delta', LIMITS.memoryDeltaMax)
        const opKey = `memory:${ctx.sessionId ?? 'scope'}:${exec.callId}`
        // I13: the single MEMORY.md write entry — per-bot serial queue, idempotent on `(botId, opKey)`.
        await facade.bots.appendMemory(ctx.botId, delta, opKey)
        ctx.log('memory.write', { botId: ctx.botId })
        return { ok: true, memory_op: opKey }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.progressUpdate,
      description: 'Append one progress line to the progress card of one of your workers (a dispatch you started). Workers report their own progress through the same tool inside their session.',
      parameters: { ...progressParameters, dispatch_id: str('One of your dispatch ids. Omit it when exactly one of your workers is running.') },
      output: progressOutput,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const dispatchId = resolveDispatch(ctx, args.dispatch_id)
        await reportProgress(ctx, dispatchId, args.step)
        return { ok: true, dispatch_id: dispatchId }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemAdd,
      description: facade.items.autoCreate === false
        ? 'Create a work item you own in a room: a tracked unit of work with a status, links and a question card. Use it for anything the human should be able to follow.'
        : 'Create a work item you own in a room only for self-initiated work or a distinct sub-task. Do NOT call this for a task the human @-mentioned you about—the system already opened a work item for this turn; update it directly with item_set / item_ask / item_done without item_id.',
      parameters: {
        title: req(str(`Short title, 1..${String(LIMITS.itemTitleMax)} characters.`)),
        description: str(`What the item is about, ≤ ${String(LIMITS.itemDescriptionMax)} characters.`),
        done_means: str(`How a human can tell it is done, ≤ ${String(TOOL_LIMITS.doneMeansMax)} characters.`),
        room_id: roomIdParam,
      },
      output: itemSummary,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const roomId = resolveRoom(ctx, args.room_id)
        const title = text(args.title, 'title', LIMITS.itemTitleMax)
        const description = optionalText(args.description, 'description', LIMITS.itemDescriptionMax)
        const doneMeans = optionalText(args.done_means, 'done_means', TOOL_LIMITS.doneMeansMax)
        const reused = await adoptBoundItemOnAdd(facade, { botId: ctx.botId, roomId, turnOpId: ctx.turnOpIdOf?.(), title, description, doneMeans, actor: bot }, ctx.log)
        if (reused !== undefined) return itemSummaryOf(reused)
        const item = await facade.items.create({
          roomId, ownerBotId: ctx.botId, title,
          ...(description === undefined ? {} : { description }),
          ...(doneMeans === undefined ? {} : { doneMeans }),
          actor: bot,
        })
        ctx.log('item.add', { botId: ctx.botId, itemId: item.id })
        return itemSummaryOf(item)
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemSet,
      description: 'Change a work item you own while it is open: its title, description, done_means and / or status (with an optional note). Use status needs_you when you need the human and waiting when you are blocked. You cannot close an item with a running worker, nor force it.',
      parameters: {
        item_id: followingItem,
        status: statusParam,
        note: str(`Status note shown to the human, ≤ ${String(LIMITS.itemTextMax)} characters.`),
        title: str(`New title, 1..${String(LIMITS.itemTitleMax)} characters.`),
        description: str(`New description, ≤ ${String(LIMITS.itemDescriptionMax)} characters.`),
        done_means: str(`New definition of done, ≤ ${String(TOOL_LIMITS.doneMeansMax)} characters.`),
      },
      output: itemSummary,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const resolvedId = resolveItemId(ctx, args.item_id)
        if (args.status === undefined && args.title === undefined && args.description === undefined && args.done_means === undefined) {
          throw new ToolFailure('InvalidArguments', 'item_set needs at least one of status, title, description, done_means')
        }
        let item = facade.items.get(resolvedId)
        if (item === undefined) throw new BotRoomsError('ItemNotFound', resolvedId)
        if (args.title !== undefined || args.description !== undefined || args.done_means !== undefined) {
          item = await facade.items.edit(resolvedId, {
            ...(args.title === undefined ? {} : { title: text(args.title, 'title', LIMITS.itemTitleMax) }),
            ...(args.description === undefined ? {} : { description: optionalText(args.description, 'description', LIMITS.itemDescriptionMax) }),
            ...(args.done_means === undefined ? {} : { doneMeans: optionalText(args.done_means, 'done_means', TOOL_LIMITS.doneMeansMax) }),
          }, bot)
        }
        if (args.status !== undefined) item = await facade.items.transition(resolvedId, args.status, bot, optionalText(args.note, 'note', LIMITS.itemTextMax))
        ctx.log('item.set', { botId: ctx.botId, itemId: resolvedId, status: item.status })
        return itemSummaryOf(item)
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemShow,
      description: 'Read one work item in a room you sit in: its fields, links, question state and the event log (who changed what, when).',
      parameters: { item_id: itemId },
      output: closed({
        item_id: req(str()), number: req(int()), room_id: req(str()), owner_id: req(str()), title: req(str()), status: req(str()),
        description: req(json()), done_means: req(json()), closed_by: req(json()), ask_state: req(json()), links: req(arr(json())), events: req(arr(json())),
      }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const detail = facade.items.detail(args.item_id)
        if (detail === undefined) throw new BotRoomsError('ItemNotFound', args.item_id)
        if (!facade.rooms.get(detail.item.roomId)?.memberIds.includes(ctx.botId)) throw new BotRoomsError('NotMember', detail.item.roomId)
        return {
          item_id: detail.item.id, number: detail.number, room_id: detail.item.roomId, owner_id: detail.item.ownerId, title: detail.item.title, status: detail.item.status,
          description: detail.description ?? null, done_means: detail.doneMeans ?? null, closed_by: detail.closedBy ?? null, ask_state: detail.item.ask?.state ?? null,
          links: detail.item.links.map((link) => ({ ...link })), events: detail.events.map((event) => ({ id: event.id, kind: event.kind, actor: event.actor, data: event.data, at: event.at })),
        }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemList,
      description: 'List work items of the rooms you sit in (or of one room), newest status as stored; filter by status to see only open work.',
      parameters: { room_id: roomIdParam, status: statusParam },
      output: closed({ items: req(arr(closed({ item_id: req(str()), room_id: req(str()), owner_id: req(str()), title: req(str()), status: req(str()) }))) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const rooms = args.room_id === undefined
          ? facade.rooms.list().filter((room) => room.memberIds.includes(ctx.botId)).map((room) => room.id)
          : [resolveRoom(ctx, args.room_id)]
        const items = rooms.flatMap((roomId) => facade.items.list(roomId))
          .filter((item) => args.status === undefined || item.status === args.status)
          .map((item) => ({ item_id: item.id, room_id: item.roomId, owner_id: item.ownerId, title: item.title, status: item.status }))
        return { items }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemLink,
      description: 'Attach a link to a work item you own: a dispatch you started, a pull request, a URL or a file path.',
      parameters: {
        item_id: followingItem,
        type: req(enumeration(['dispatch', 'pr', 'url', 'file'], 'Link type. A dispatch must be one you started.')),
        ref: req(str('The link target: dispatch id, PR reference, URL or file path.')),
      },
      output: itemSummary,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const resolvedId = resolveItemId(ctx, args.item_id)
        const link = linkOf(ctx, args.type, args.ref)
        const item = await facade.items.edit(resolvedId, { addLink: link }, bot)
        ctx.log('item.link', { botId: ctx.botId, itemId: resolvedId, type: link.type })
        return itemSummaryOf(item)
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemComment,
      description: `Append a comment to the event log of a work item you own (≤ ${String(TOOL_LIMITS.commentMax)} characters). Comments do not wake anyone.`,
      parameters: { item_id: itemId, text: req(str('The comment.')) },
      output: itemSummary,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const item = await facade.items.append(args.item_id, { kind: 'commented', data: { text: text(args.text, 'text', TOOL_LIMITS.commentMax) }, mail: false }, bot)
        return itemSummaryOf(item)
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemDone,
      description: 'Mark a work item you own as done. Refused while one of its workers is still running.',
      parameters: { item_id: followingItem, note: str(`Optional closing note, ≤ ${String(LIMITS.itemTextMax)} characters.`) },
      output: itemSummary,
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const resolvedId = resolveItemId(ctx, args.item_id)
        const item = await facade.items.transition(resolvedId, 'done', bot, optionalText(args.note, 'note', LIMITS.itemTextMax))
        ctx.log('item.done', { botId: ctx.botId, itemId: resolvedId })
        return itemSummaryOf(item)
      }),
    }),

    defineTool({
      name: TOOL_NAMES.itemAsk,
      description: 'Ask the human a question on a work item you own: 1..5 questions, each with up to 8 options and an optional recommended index. A question card appears in the room; when the human answers you are woken with the answers. The item waits in needs_you.',
      parameters: {
        item_id: followingItem,
        questions: req(arr(obj({
          prompt: req(str('The question, 1..500 characters.')),
          options: req(arr(str('Option label, 1..150 characters.'), 'Answer options the human clicks; free text is always possible.')),
          multi: bool('Whether several options may be picked.'),
          recommended: int('Zero-based index of the recommended option.'),
        }), 'One question.')),
      },
      output: closed({ ok: req(bool()), item_id: req(str()), question_post_id: req(str()) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const resolvedId = resolveItemId(ctx, args.item_id)
        const questions: ItemQuestion[] = args.questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended }))
        const questionPostId = await facade.items.ask(resolvedId, questions, bot)
        ctx.log('item.ask', { botId: ctx.botId, itemId: resolvedId, questionPostId })
        return { ok: true, item_id: resolvedId, question_post_id: questionPostId }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.handoffReply,
      description: 'Answer the hand-off you were woken for: accept=true only acknowledges it; accept=false sends your reason back to the bot that asked. Answer once; the id is in your turn body — omit it only when your turn has exactly one pending hand-off (several of your turns may be running at once: then pass the id).',
      parameters: {
        accept: req(bool('true to take the work, false to decline.')),
        reason: str(`Why you decline, ≤ ${String(TOOL_LIMITS.reasonMax)} characters.`),
        handoff_id: str('The hand-off id from your turn body.'),
      },
      output: closed({ ok: req(bool()), handoff_id: req(str()), accept: req(bool()) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const handoffId = args.handoff_id ?? pendingHandoffId(ctx)
        await facade.handoff.reply(ctx.botId, handoffId, args.accept, optionalText(args.reason, 'reason', TOOL_LIMITS.reasonMax))
        ctx.log('handoff.reply', { botId: ctx.botId, handoffId, accept: args.accept })
        return { ok: true, handoff_id: handoffId, accept: args.accept }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.dispatch,
      description: 'Start a worker on your task in a new git worktree (a separate agent session) whose working directory is that worktree. It reports progress on a card in the room and ends with worker_done. Up to 3 workers per bot, 8 in total. Link it to a work item with item_id.',
      parameters: {
        // Without this the bot sends the worker to the repository's main checkout (seen in acceptance).
        task: req(str(`The complete task for the worker, ≤ ${String(TOOL_LIMITS.taskMax)} characters. The worker already starts inside its own new worktree of the repository: write paths relative to that working directory, and never send it to the repository's main checkout.`)),
        repo: str('Repository path; must be the room\'s working directory or inside it, or one of your working directories or inside one, and never inside a session worktree. Omit it to branch from your session\'s own worktree when you have one (the worker\'s worktree is created beside it, under the repository\'s main root), else the room default.'),
        room_id: roomIdParam,
        item_id: str('A work item you own in that room; the worker is linked to it and blocks its closing while running.'),
      },
      output: closed({ ok: req(bool()), dispatch_id: req(str()), branch: req(str()), worktree_path: req(str()), item_id: req(json()) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const roomId = resolveRoom(ctx, args.room_id)
        const match = args.item_id === undefined ? bindingOf(facade, ctx.botId, roomId, ctx.turnOpIdOf?.(), ctx.log) : undefined
        const resolvedId = match?.kind === 'item' ? match.itemId : args.item_id
        if (resolvedId !== undefined) {
          const item = facade.items.get(resolvedId)
          if (item === undefined) throw new BotRoomsError('ItemNotFound', resolvedId)
          // Orca assignee check: the worker may only be attached to the caller's own item, in the same room.
          if (item.ownerId !== ctx.botId) throw new BotRoomsError('NotOwner', resolvedId)
          if (item.roomId !== roomId) throw new ToolFailure('InvalidArguments', 'item_id belongs to another room; pass that room as room_id')
        }
        const dispatch = await facade.dispatch.start(ctx.botId, {
          roomId, ...(args.repo === undefined ? {} : { repo: text(args.repo, 'repo', TOOL_LIMITS.pathMax) }), task: text(args.task, 'task', TOOL_LIMITS.taskMax),
          ...(resolvedId === undefined ? {} : { itemId: resolvedId }),
        })
        return { ok: true, dispatch_id: dispatch.id, branch: dispatch.branch, worktree_path: dispatch.worktreePath, item_id: dispatch.itemId ?? null }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.dispatchFollowUp,
      description: 'Open the next round of one of your workers after it reported (succeeded, failed, unknown or cancelled), in the SAME worktree and branch, so it sees the previous rounds\' commits and uncommitted work. Pass the dispatch id of the latest round. If that worker is still running it is cancelled first (without a receipt to you; its work stays in the worktree). revision is the new round\'s instruction — what to change, add or retry. You choose how the worker continues (mode): resume = the previous round\'s agent session is resumed with the revision as its next message, so it keeps its full context — right when the revision builds on what it just did; fresh = a new session that gets only a pointer and the revision and reads the previous round\'s task, report and commits on demand — right when the previous context would mislead or you want a clean start. The answer\'s mode is the one that ran: a resume whose session could not be restored opens fresh. A task has a bounded number of rounds (you are told when it is reached: then start a new task with bot-rooms_dispatch).',
      parameters: {
        dispatch_id: req(str('The dispatch id of the worker to follow up on: the latest round of its task, as returned by bot-rooms_dispatch or a former bot-rooms_dispatch_follow_up.')),
        revision: req(str(`What the new round must do, ≤ ${String(TOOL_LIMITS.taskMax)} characters. The worker already sits in the task's worktree: write paths relative to its working directory.`)),
        mode: req(enumeration(FOLLOW_UP_MODES, 'resume: continue the previous round\'s agent session (it keeps its context; the revision is its next message). fresh: a new session briefed with a pointer and the revision, reading the previous round on demand.')),
      },
      output: closed({ ok: req(bool()), dispatch_id: req(str()), round: req(int('The round the new worker runs, 1 being the original dispatch.')), branch: req(str()), mode: req(enumeration(FOLLOW_UP_MODES, 'The mode that ran: a resume whose session could not be restored answers fresh.')) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        const opened = await facade.dispatch.followUp(ctx.botId, { dispatchId: args.dispatch_id, revision: text(args.revision, 'revision', TOOL_LIMITS.taskMax), mode: args.mode })
        return { ok: true, dispatch_id: opened.dispatch.id, round: roundOf((id) => facade.dispatch.get(id), opened.dispatch.id) ?? 1, branch: opened.dispatch.branch, mode: opened.mode }
      }),
    }),
  ]
}
