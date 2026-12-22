/**
 * Shared by the design 009 S4 receipt tests (`worker-receipt.test.ts`, `worker-receipt-edges.test.ts`): the real
 * composition root over the fake workers (as `dispatch.test.ts` builds it; `setupRestartable` opens it again for a
 * restart) and readers for the `worker_failed` receipt turns, their posts (the system line with the `worker-failed`
 * notice) and their deliveries.
 */
import type { TestContext } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import type { Post, Turn, TurnTrigger } from '../../shared/domain/index.ts'
import { ScriptedBackend, waitFor, type Delivery } from '../helpers/app-harness.ts'
import { createHarness, type Harness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

export type WorkerFailedTrigger = Extract<TurnTrigger, { readonly kind: 'worker_failed' }>

export interface Built {
  readonly app: BotRoomsApp
  readonly backend: ScriptedBackend
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly workers: FakeWorkers
  readonly worktree: FakeWorktree
}

export async function setup(t: TestContext, options: { readonly workerRunMaxMs?: number; readonly workers?: boolean } = {}): Promise<Built> {
  const storage = await createHarness()
  const worktree = new FakeWorktree()
  const workers = new FakeWorkers()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = new ScriptedBackend()
  const app = await open(storage, backend, workers, worktree, log, options)
  await app.recover()
  t.after(async () => {
    await app.dispose()
    await storage.cleanup()
  })
  return { app, backend, logs, workers, worktree }
}

async function open(storage: Harness, backend: ScriptedBackend, workers: FakeWorkers, worktree: FakeWorktree, log: Log, options: { readonly workerRunMaxMs?: number; readonly workers?: boolean }): Promise<BotRoomsApp> {
  return createApp(await storage.open(), {
    backendFor: () => backend,
    openWorker: options.workers === false ? undefined : workers.openWorker,
    worktree,
  }, { log, sleep: async () => {}, ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }) })
}

/** The same composition root over one storage that is opened again — a restart (design 009 WF6 / WF16); each app's `dispose` is the test's. */
export interface Restartable extends Omit<Built, 'app'> {
  /** A fresh app over the same storage, recovered like a restart does. */
  build(): Promise<BotRoomsApp>
}

export async function setupRestartable(t: TestContext): Promise<Restartable> {
  const storage = await createHarness()
  t.after(async () => { await storage.cleanup() })
  const worktree = new FakeWorktree()
  const workers = new FakeWorkers()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = new ScriptedBackend()
  return {
    backend, logs, workers, worktree,
    build: async () => {
      const app = await open(storage, backend, workers, worktree, log, {})
      await app.recover()
      return app
    },
  }
}

export interface Room {
  readonly bots: readonly string[]
  readonly roomId: string
}

/**
 * A room with one bot per name, each with `/repos/alpha` to dispatch into; `bots` is in the order given, `ids` by name
 * (`const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')`).
 */
export async function roomWith<T extends readonly string[]>(app: BotRoomsApp, ...names: T): Promise<Room & { readonly ids: Record<T[number], string> }> {
  const bots: string[] = []
  const ids = {} as Record<T[number], string>
  for (const name of names) {
    const id = (await app.facade.bots.create({ name, workingDirs: ['/repos/alpha'] })).id
    bots.push(id)
    ;(ids as Record<string, string>)[name] = id
  }
  const roomId = (await app.facade.rooms.create({ name: 'workroom', memberIds: bots, replyMode: 'mentions' })).id
  return { bots, roomId, ids }
}

/**
 * A running dispatch with `steps` progress steps buffered for its card. The steps are not waited for: every settlement
 * (report, budget, sink status, cancel) flushes the buffer before the receipt is reserved, so the receipt reads them.
 */
export async function runningWorker(built: { readonly app: BotRoomsApp }, in_: { readonly botId: string; readonly roomId: string }, task: string, steps = 0): Promise<string> {
  const { app } = built
  const dispatch = await app.facade.dispatch.start(in_.botId, { roomId: in_.roomId, repo: '/repos/alpha', task })
  for (let at = 1; at <= steps; at += 1) await app.facade.dispatch.progress(dispatch.id, { at, text: `step ${String(at)}` })
  return dispatch.id
}

export const workerCardOf = async (app: BotRoomsApp, roomId: string, dispatchId: string): Promise<Post | undefined> =>
  (await app.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'worker')

export const receiptsOf = (app: BotRoomsApp, roomId: string, botId?: string): Turn[] =>
  app.facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'worker_failed' && (botId === undefined || turn.botId === botId))

export const triggerOf = (turn: Turn): WorkerFailedTrigger => turn.trigger as WorkerFailedTrigger

export const waitReceipts = (app: BotRoomsApp, roomId: string, count: number, botId?: string): Promise<Turn[]> =>
  waitFor(() => receiptsOf(app, roomId, botId), (turns) => turns.length >= count, `${String(count)} receipt turn(s)`).then((turns) => turns.slice(0, count))

/** The first `worker_failed` turn of the bot (a dispatch has one receipt). */
export const waitReceipt = async (app: BotRoomsApp, roomId: string, botId: string): Promise<Turn> => (await waitReceipts(app, roomId, 1, botId))[0]!

/** The receipt line of a dispatch: the system post carrying its `worker-failed` notice. */
export const receiptPostsOf = async (app: BotRoomsApp, roomId: string, dispatchId: string): Promise<Post[]> =>
  (await app.facade.posts.page(roomId)).filter((post) => post.notice?.kind === 'worker-failed' && post.dispatchId === dispatchId)

export const waitReceiptPosts = (app: BotRoomsApp, roomId: string, dispatchId: string, count = 1): Promise<Post[]> =>
  waitFor(() => receiptPostsOf(app, roomId, dispatchId), (posts) => posts.length >= count, `${String(count)} receipt post(s)`).then((posts) => posts.slice(0, count))

export const waitReceiptLine = async (app: BotRoomsApp, roomId: string, dispatchId: string): Promise<Post> => (await waitReceiptPosts(app, roomId, dispatchId))[0]!

export const receiptDeliveries = (built: Pick<Built, 'backend'>, botId: string) =>
  built.backend.deliveries.filter((delivery) => delivery.botId === botId && delivery.input.trigger.kind === 'worker_failed')

/** The `index`-th receipt delivery of the bot, once it exists. */
export const waitReceiptDelivery = async (built: Built, botId: string, index = 0): Promise<Delivery> =>
  (await waitFor(() => receiptDeliveries(built, botId), (all) => all.length > index, `receipt delivery ${String(index)}`))[index]!

/** The instruction after the quoted history: where the receipt's own words are. */
export const instructionOf = (body: string): string => body.split('\n</quoted_room_history>\n')[1] ?? ''

/** The system posts that report how the given turn ended (「… 回合失败 / 已取消」). */
export const endPostsOf = async (app: BotRoomsApp, roomId: string, turnOpId: string): Promise<Post[]> =>
  (await app.facade.posts.page(roomId)).filter((post) => post.author.kind === 'system' && post.turnOpId === turnOpId && post.text.includes('回合'))

export const logsOf = (built: Pick<Built, 'logs'>, event: string): Array<Record<string, unknown>> => built.logs.filter((entry) => entry.event === event).map((entry) => entry.data)
