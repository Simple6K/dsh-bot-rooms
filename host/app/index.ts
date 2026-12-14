/**
 * Composition root (design 3.2 "Facade（L3 唯一公开面）", 5.3 启动恢复流程): builds storage →
 * bots / posts → rooms → turns → handoff → items → approval → dispatch, wires the allowed edges
 * (rooms → leaves synchronous; leaves → `rooms.enqueue`), runs the startup recovery in order and
 * owns `dispose()`. `host/index.ts` only hands in the dsh services and backends.
 */
import type { CliPromptReply } from '../../shared/protocol/cli.ts'
import { isOpenItem } from '../../shared/domain/index.ts'
import type { RoomMessage } from '../../shared/domain/types.ts'
import type { Facade } from '../facade.ts'
import { createApproval, type ApprovalModule } from '../approval/index.ts'
import type { PromptRequestInfo } from '../backends/claude-stream-json/index.ts'
import { createBots } from '../bots/index.ts'
import { createDispatch, type DispatchModule } from '../dispatch/index.ts'
import { createHandoff, type HandoffModule } from '../handoff/index.ts'
import { createItems, type ItemsModule } from '../items/index.ts'
import { createPosts } from '../posts/index.ts'
import { createRooms, type RoomsModule } from '../rooms/index.ts'
import { openStorage, type Storage, type StorageHost } from '../storage/index.ts'
import type { RetryOptions, Sleeper } from '../storage/retry.ts'
import { createTurns, type TurnsDeps, type TurnsModule } from '../turns/index.ts'
import { createToolRegistrar, type ToolRegistrarModule } from '../tools/index.ts'
import type { ShellRunner } from '../tools/shell.ts'
import type { BotBackendInput, GitWorktree, HistoryReader, SkillMount, WorkerInput, WorkerSession } from '../ports.ts'

export type Log = (event: string, data: Record<string, unknown>) => void

/** Turns-owned facts the adapters need but cannot import (turns is built after the backends). */
export interface BackendHooks {
  /** Whether the bot has a queued or running turn (cli-acp postpones an idle dispose while true). */
  readonly hasPending: (botId: string) => boolean
}

export interface BackendRegistry {
  /** The adapter for a bot's agent kind; undefined = the bot has no usable backend. */
  readonly backendFor: TurnsDeps['backendFor']
  /** `BotBackend.openWorker` of that adapter; undefined when it cannot run workers. */
  readonly openWorker: ((input: BotBackendInput, worker: WorkerInput) => Promise<WorkerSession>) | undefined
  /** S2: the `prompt` CLI verb into the stream-json backend (a child's permission-prompt MCP server calls it); absent → the verb answers `BackendUnavailable`. */
  readonly prompt?: ((botId: string, request: PromptRequestInfo) => Promise<CliPromptReply>) | undefined
  /** Home `skills/` mount (`backends/skills-home`); its catalog cache is invalidated after an import. */
  readonly skills?: (SkillMount & { invalidate(botId: string): void }) | undefined
  readonly worktree: GitWorktree | undefined
  /** Called once by `createApp` after turns exists; adapters read the hooks lazily. */
  attach?(hooks: BackendHooks): void
  /** Plugin unload: tear down every child process the adapters own. */
  dispose?(): Promise<void>
}

export interface AppOptions {
  readonly now?: (() => number) | undefined
  readonly sleep?: Sleeper | undefined
  readonly log?: Log | undefined
  /** Shell runner behind `bot-rooms_worker_shell` (tests inject a double); default `/bin/sh -c` in the worktree. */
  readonly shell?: ShellRunner | undefined
  /** F12 worker budget override (tests); default `LIMITS.workerRunMaxMs`. */
  readonly workerRunMaxMs?: number | undefined
  /** F2 turn budget override (tests); default `LIMITS.turnRunMaxMs`. */
  readonly turnRunMaxMs?: number | undefined
  /** Facade event taps for the L4 adapters (`skills.imported` → `backends.skills.invalidate`). */
  readonly onBotEvent?: ((event: 'bot.saved' | 'memory.write' | 'skills.imported', botId: string) => void) | undefined
}

export interface BotRoomsApp {
  readonly facade: Facade
  readonly storage: Storage
  readonly bots: Facade['bots']
  readonly posts: Facade['posts']
  readonly rooms: RoomsModule
  readonly turns: TurnsModule
  readonly handoff: HandoffModule
  readonly items: ItemsModule
  readonly approval: ApprovalModule
  readonly dispatch: DispatchModule
  readonly backends: BackendRegistry
  /** `ToolRegistrar` port implementation (3.4 / 3.5): the backends call `register` per agent scope. */
  readonly tools: ToolRegistrarModule
  /** 5.3, in order: rooms index + I10 → turns replay / probe → handoff-eval + owed mails → dispatch → items pump. */
  recover(): Promise<void>
  dispose(): Promise<void>
}

/** `undefined` when the domain did not open; `storageUnavailableReason()` says why. */
export async function openAppStorage(host: StorageHost, options: AppOptions = {}): Promise<Storage | undefined> {
  const opened = await openStorage(host, options.now === undefined ? {} : { now: options.now })
  return opened.ok ? opened.storage : undefined
}

export function createApp(storage: Storage, backends: BackendRegistry, options: AppOptions = {}): BotRoomsApp {
  const now = options.now ?? (() => Date.now())
  const log = options.log ?? (() => undefined)
  const retry: RetryOptions = { sleep: options.sleep }
  let roomsRef: RoomsModule | undefined
  let handoffRef: HandoffModule | undefined
  let itemsRef: ItemsModule | undefined
  let dispatchRef: DispatchModule | undefined

  const posts = createPosts({
    storage,
    retry,
    // The RoomIndex refreshes on every persisted post write (design 4.3); rooms is built right below.
    onWrite: (roomId) => { roomsRef?.postWritten(roomId) },
  })

  const bots = createBots({
    storage,
    retry,
    now,
    onEvent: (event, botId) => { log(event, { botId }); options.onBotEvent?.(event, botId) },
    inAnyRoom: (botId) => storage.rooms.list().some((room) => room.memberIds.includes(botId)),
  })

  const rooms = createRooms({ storage, bots, posts, now, retry, log })
  roomsRef = rooms
  const enqueueSystem: TurnsDeps['enqueueSystem'] = (_roomId, cmd) => rooms.enqueue(cmd, 'system')

  /** Design 1.5 step 1.5: the room's latest trigger posts with their turns and completed replies (in-memory). */
  const history: HistoryReader = {
    recent(roomId, limit) {
      const turns = storage.turns.list()
      return storage.posts.all(roomId)
        .filter((post) => post.author.kind !== 'bot')
        .slice(-limit)
        .map((post): RoomMessage => ({
          id: post.id, roomId: post.roomId, seq: post.seq, author: post.author, text: post.text, createdAt: post.createdAt, replyTo: post.replyTo,
          turns: turns
            .filter((record) => record.roomId === roomId && record.trigger.kind === 'post' && record.trigger.postId === post.id)
            .map((record) => ({ operationId: record.operationId, botId: record.botId, botName: bots.get(record.botId)?.name ?? record.botId, error: record.state === 'failed' })),
        }))
    },
    completed(roomId, window) {
      const wanted = new Set(window.flatMap((message) => message.turns.map((turn) => turn.operationId)))
      const replies = new Map<string, string>()
      for (const post of storage.posts.all(roomId)) {
        if (post.turnOpId !== undefined && wanted.has(post.turnOpId) && post.author.kind === 'bot') replies.set(post.turnOpId, post.text)
      }
      return replies
    },
  }

  const turns = createTurns({
    storage,
    bots,
    roomMembers: (roomId) => storage.rooms.get(roomId)?.memberIds,
    roomName: (roomId) => storage.rooms.get(roomId)?.name ?? roomId,
    roomDefaultWorkingDir: (roomId) => storage.rooms.get(roomId)?.defaultWorkingDir,
    history,
    postOf: (postId) => posts.get(postId),
    // Late-bound: handoff / items are built after turns (they need `turns` and `rooms`).
    mailOf: (mailId) => handoffRef?.infoOf(mailId),
    wakeOf: (eventId) => itemsRef?.wakeInfo(eventId),
    backendFor: backends.backendFor,
    enqueueSystem,
    now,
    sleep: options.sleep,
    log,
    ...(options.turnRunMaxMs === undefined ? {} : { turnRunMaxMs: options.turnRunMaxMs }),
  })

  const handoff = createHandoff({ storage, bots, rooms, turns, now, retry, log })
  handoffRef = handoff
  backends.attach?.({ hasPending: (botId) => turns.hasPending(botId) })

  const dispatch = createDispatch({
    storage,
    bots,
    worktree: backends.worktree,
    openWorker: backends.openWorker,
    enqueueSystem,
    // `worker_done` on a dispatch linked to an item: one `commented` event owing the owner a wake.
    noteItem: async (itemId, event) => {
      const current = itemsRef?.get(itemId)
      // A closed item is not woken for a worker that outlived it (I6: the human closed it on purpose or forced past the guard).
      if (itemsRef === undefined || current === undefined || !isOpenItem(current.status)) return
      await itemsRef.append(itemId, event, { kind: 'system' })
    },
    ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }),
    now,
    retry,
    log,
  })
  dispatchRef = dispatch

  const items = createItems({
    storage,
    bots,
    rooms,
    openWorkOf: (itemId) => dispatchRef?.openWorkOf(itemId) ?? { workers: [] },
    enqueueSystem,
    now,
    sleep: options.sleep,
    retry,
    log,
  })
  itemsRef = items

  const approval = createApproval({ storage, enqueueSystem, retry })

  rooms.bind({
    turns,
    handoff,
    items,
    approval,
    mailTarget: (mailId) => handoff.infoOf(mailId)?.toBotId,
    // A worker's approval card is resolved by dispatch (the resolver its sink handed to the adapter).
    dispatch,
  })

  const facade: Facade = { bots, rooms, posts, turns, handoff, items, approval, dispatch }

  // L4 wiring (3.5 工具触达): the `ToolRegistrar` port implementation over the finished Facade; the
  // dsh-agent backend reaches it through `BackendRegistry`/options and calls it per agent scope.
  const tools = createToolRegistrar({ facade, log, ...(options.now === undefined ? {} : { now: options.now }), ...(options.shell === undefined ? {} : { shell: options.shell }) })

  return {
    facade,
    storage,
    bots,
    posts,
    rooms,
    turns,
    handoff,
    items,
    approval,
    dispatch,
    backends,
    tools,
    async recover() {
      // Index + I10 + stale approval cards first; the pending count is rebuilt by turns before any
      // handoff-eval reserves a turn (I17); the F34 handoff scan runs after the replay is queued.
      await rooms.recover()
      await turns.recover()
      await rooms.recoverHandoffs()
      await handoff.recover()
      await dispatch.recover()
      await items.recover()
      items.start()
      log('app.recovered', {})
    },
    async dispose() {
      items.stop()
      await dispatch.dispose()
      await turns.dispose()
      // Turns aborted their deliveries first; now the child processes go through the teardown ladder.
      await backends.dispose?.()
      await rooms.dispose()
      await storage.close()
    },
  }
}

