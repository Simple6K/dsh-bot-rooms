/**
 * Composition root (design 3.2 "Facade（L3 唯一公开面）", 5.3 启动恢复流程): builds storage →
 * bots / posts → rooms → turns → handoff → items → approval → dispatch, wires the allowed edges
 * (rooms → leaves synchronous; leaves → `rooms.enqueue`), runs the startup recovery in order and
 * owns `dispose()`. `host/index.ts` only hands in the dsh services and backends.
 */
import type { CliPromptReply } from '../../shared/protocol/cli.ts'
import type { BackendKind } from '../../shared/protocol/enums.ts'
import { isOpenItem } from '../../shared/domain/index.ts'
import type { RoomMessage } from '../../shared/domain/types.ts'
import type { Facade } from '../facade.ts'
import { createApproval, type ApprovalModule } from '../approval/index.ts'
import type { PromptRequestInfo } from '../backends/claude-stream-json/index.ts'
import { createBots } from '../bots/index.ts'
import { createDispatch, type DispatchModule } from '../dispatch/index.ts'
import { createHandoff, resultMailId, type HandoffModule } from '../handoff/index.ts'
import { bindingOf } from '../items/binding.ts'
import { createItems, type ItemsModule } from '../items/index.ts'
import { createPosts } from '../posts/index.ts'
import { createRooms, type RoomsModule } from '../rooms/index.ts'
import { openStorage, type Storage, type StorageHost } from '../storage/index.ts'
import type { RetryOptions, Sleeper } from '../storage/retry.ts'
import { createTurns, type TurnsDeps, type TurnsModule } from '../turns/index.ts'
import { createToolRegistrar, type ToolRegistrarModule } from '../tools/index.ts'
import type { ShellRunner } from '../tools/shell.ts'
import type { BotBackendInput, GitWorktree, HistoryReader, SkillMount, WorkerInput, WorkerSession } from '../ports.ts'
import { removeWorktree, sessionWorktreeBotIdOf } from '../worktree-paths.ts'

export type Log = (event: string, data: Record<string, unknown>) => void

/** Turns-owned facts the adapters need but cannot import (turns is built after the backends). */
export interface BackendHooks {
  /** Whether the bot has a queued or running turn — in that room when one is given, else in any room (the CLI adapters postpone an idle dispose while true). */
  readonly hasPending: (botId: string, roomId?: string | undefined) => boolean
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
  /**
   * Design 002 B4 / R4' (`bot.remove`): every built adapter disposes the bot's session, child processes and
   * tokens, then its `backends` row goes. Never throws. Absent in a registry that serves no adapter
   * that can own anything of a bot's (`host/backends` `BackendsRegistry` is the full type).
   */
  forgetBot?(botId: string): Promise<void>
  /** Design 003 N7: the bot's session of one room closes in every built adapter; never throws. */
  disposeRoom?(botId: string, roomId: string): Promise<void>
  /** Design 003: the room's session id leaves the bot's `backends` row; never throws. */
  forgetRoomSession?(botId: string, roomId: string): Promise<void>
  /**
   * Design 011 §4.4 「换绑后端种类」: the adapter of `kind` — the bot's OLD one, the new one is mid-`open` — closes
   * the room's session, so the worktree that entry names can go. No adapter built for that kind → a no-op.
   */
  disposeRoomOfKind?(kind: BackendKind, botId: string, roomId: string): Promise<void>
}

export interface AppOptions {
  readonly summary?: import('../items/summary.ts').TaskSummaryModel | undefined
  readonly itemsAutoCreate?: boolean | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: Sleeper | undefined
  readonly log?: Log | undefined
  /** Shell runner behind `bot-rooms_worker_shell` (tests inject a double); default `/bin/sh -c` in the worktree. */
  readonly shell?: ShellRunner | undefined
  /** F12 worker budget override (tests); default `LIMITS.workerRunMaxMs`. */
  readonly workerRunMaxMs?: number | undefined
  /** F2 turn budget override (tests); default `LIMITS.turnRunMaxMs`. */
  readonly turnRunMaxMs?: number | undefined
  /** Design 008 K2: the absolute ceiling of one delivery (the plugin config `turns.maxWallMs`); default `LIMITS.turnWallMaxMs`. */
  readonly turnWallMaxMs?: number | undefined
  /** Design 003 R0: sessions open at once, plugin-wide (the plugin config `sessions.maxOpen`); default `LIMITS.sessionsOpenMax`, 0 = no limit. */
  readonly maxOpenSessions?: number | undefined
  /** Design 011 F2: fork lines per busy (bot, room) (the plugin config `turns.maxForks`); default `LIMITS.turnForksMax`, 0 = never fork. */
  readonly maxForks?: number | undefined
  /** Design 010 D5: rounds one worker lineage may have (the plugin config `workers.followUpRoundsMax`); default `LIMITS.workerFollowUpRoundsMax`. */
  readonly workerFollowUpRoundsMax?: number | undefined
  /**
   * The hand-off chain depth cap (the plugin config `handoffs.depthMax`); default `LIMITS.handoffDepthMax`. Read by
   * `handoff.plan` (who wakes) and by the receipt body's 「depth limit」 line — one value so the two agree.
   */
  readonly handoffDepthMax?: number | undefined
  /** Design 010 L13: how long a follow-up round waits for the previous round's execution to end (tests inject a short one); default `LIMITS.workerRetireWaitMs`. */
  readonly workerRetireWaitMs?: number | undefined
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
  /** 5.3, in order: orphan sweep (design 002 step 0, storage usable only) → rooms index + I10 → turns replay / probe → handoff-eval + owed mails → dispatch → items pump. */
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
    log,
    onEvent: (event, botId) => { log(event, { botId }); options.onBotEvent?.(event, botId) },
    // B1: the names, for the BotInRoom message the client shows.
    inAnyRoom: (botId) => storage.rooms.list().filter((room) => room.memberIds.includes(botId)).map((room) => room.name),
    // B3 → B4 → R4' (design 002), after the bots row is gone. Late-bound: these modules are built below.
    // Design 011 §4.4: `turns.forgetBot` runs BEFORE `backends.forgetBot` — it removes the bot's session worktrees by
    // reading the `backends` row, which the latter deletes.
    afterRemove: async (botId, name) => {
      // D-20: the bots row is gone before the live turns' notices land; remember the name for those (bot, room) turns.
      rooms.rememberRemovedBot(botId, name)
      await turns.cancelBot(botId)
      await dispatch.cancelBot(botId)
      await turns.forgetBot(botId)
      await backends.forgetBot?.(botId)
      await approval.forgetBot(botId)
    },
  })

  const rooms = createRooms({ storage, bots, posts, now, retry, log })
  roomsRef = rooms
  const enqueueSystem: TurnsDeps['enqueueSystem'] = (_roomId, cmd) => rooms.enqueue(cmd, 'system')

  /** Design 1.5 step 1.5: the room's latest trigger posts with their turns and completed replies (in-memory). */
  const history: HistoryReader = {
    recent(roomId, limit) {
      const turns = storage.turns.list()
      // Design 004 N2 / K5: the catch-up is gated at the room's clear point — only posts past it enter, so a
      // bot's own pre-clear turns leave the window and `seen` is naturally -1 (every post-clear line is news).
      // Read outside any write chain (F12): a turn reserved between C3 and C5 keeps the old, ungated window.
      const clearPoint = storage.rooms.get(roomId)?.clearPoint
      return storage.posts.all(roomId)
        .filter((post) => post.author.kind !== 'bot' && (clearPoint === undefined || post.seq > clearPoint.seq))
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
    // Design 004 F13: read outside any write chain, at the moment a retry is judged.
    roomClearPoint: (roomId) => storage.rooms.get(roomId)?.clearPoint,
    history,
    postOf: (postId) => posts.get(postId),
    // Late-bound: handoff / items are built after turns (they need `turns` and `rooms`).
    mailOf: (mailId) => handoffRef?.infoOf(mailId),
    wakeOf: (eventId) => itemsRef?.wakeInfo(eventId),
    // Design 009 DW2: the dispatch record is read straight from storage (like `postOf`), not through host/dispatch.
    dispatchOf: (dispatchId) => storage.dispatches.get(dispatchId),
    backendFor: backends.backendFor,
    enqueueSystem,
    // Design 003: a closed session of (bot, room) leaves the bot's `backends` row too.
    onSessionClosed: (botId, roomId) => backends.forgetRoomSession?.(botId, roomId) ?? Promise.resolve(),
    // Design 011 F3 / N7: the session's worktree — the adapter, and the row entry read at every session creation.
    worktree: backends.worktree,
    // Design 011 §4.4 「换绑」: like `knownSessionOf`, the entry is the bot's only while the row has its CURRENT kind —
    // a rebound bot's first new-kind session must not open in the old kind's worktree (the id landing would remove it
    // under the new session, L13); it prepares its own, and the old entries go when the new id lands.
    sessionEntryOf: (botId, roomId) => {
      const row = storage.backends.get(botId)
      return row !== undefined && row.kind === bots.get(botId)?.agent.kind ? row.sessions.find((entry) => entry.roomId === roomId) : undefined
    },
    sessionEntriesOf: (botId) => storage.backends.get(botId)?.sessions ?? [],
    now,
    sleep: options.sleep,
    log,
    ...(options.turnRunMaxMs === undefined ? {} : { turnRunMaxMs: options.turnRunMaxMs }),
    ...(options.turnWallMaxMs === undefined ? {} : { turnWallMaxMs: options.turnWallMaxMs }),
    ...(options.maxOpenSessions === undefined ? {} : { maxOpenSessions: options.maxOpenSessions }),
    ...(options.maxForks === undefined ? {} : { maxForks: options.maxForks }),
    ...(options.handoffDepthMax === undefined ? {} : { handoffDepthMax: options.handoffDepthMax }),
  })

  const handoff = createHandoff({
    storage, bots, rooms, turns, now, retry, log,
    ...(options.handoffDepthMax === undefined ? {} : { depthMax: options.handoffDepthMax }),
  })
  handoffRef = handoff
  backends.attach?.({ hasPending: (botId, roomId) => turns.hasPending(botId, roomId) })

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
    // Design 009 DW4: `dispatch.start`'s Orca guard reads the linked item (items is built right below; start is only called later).
    itemOf: (itemId) => itemsRef?.isDeleting(itemId) ? undefined : itemsRef?.get(itemId),
    bindingOf: options.itemsAutoCreate === false ? undefined : (botId, roomId) => bindingOf(facade, botId, roomId, undefined, log),
    // Design 011 N12: a dispatch's default repo is the session's worktree root; no explicit repo may lie inside any session worktree.
    sessionWorktreeOf: (botId, roomId) => storage.backends.get(botId)?.sessions.find((entry) => entry.roomId === roomId)?.worktreePath,
    sessionWorktreesOf: () => storage.backends.list().flatMap((record) => record.sessions.flatMap((entry) => entry.worktreePath === undefined ? [] : [entry.worktreePath])),
    ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }),
    ...(options.workerFollowUpRoundsMax === undefined ? {} : { followUpRoundsMax: options.workerFollowUpRoundsMax }),
    ...(options.workerRetireWaitMs === undefined ? {} : { workerRetireWaitMs: options.workerRetireWaitMs }),
    // Design 010 §4.2: `previousRound` reads the lineage's commits with git; the same runner as `bot-rooms_worker_shell`.
    ...(options.shell === undefined ? {} : { shell: options.shell }),
    now,
    retry,
    log,
  })
  dispatchRef = dispatch

  const items = createItems({
    summary: options.summary, itemsAutoCreate: options.itemsAutoCreate,
    storage,
    bots,
    rooms,
    openWorkOf: (itemId) => dispatchRef?.openWorkOf(itemId) ?? { workers: [] },
    hasDispatches: (itemId) => storage.dispatches.list().some((d) => d.itemId === itemId) || (dispatchRef?.openWorkOf(itemId).workers.length ?? 0) > 0,
    turnOf: (id) => turns.get(id),
    mailOf: (mailId) => handoffRef?.infoOf(mailId),
    isHandoffDeclined: (mailId) => handoffRef?.infoOf(resultMailId(mailId)) !== undefined,
    turnsOfRoom: (roomId) => turns.list(roomId),
    enqueueSystem,
    now,
    sleep: options.sleep,
    retry,
    log,
  })
  itemsRef = items
  // 'done' alone is too early. The room must persist the reply and decide hand-offs first.
  const unsubscribeProgress = turns.subscribe((id, state) => {
    if (!items.autoCreate || state === 'reserved' || state === 'done') return
    const turn = turns.get(id)
    if (turn && (turn.trigger.kind === 'post' || turn.trigger.kind === 'handoff' || turn.trigger.kind === 'handoff_result' || turn.trigger.kind === 'handoff_failed')) {
      void items.syncTurn(turn)
    }
  })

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

  /**
   * Design 002 startup step 0: the `rooms` and `bots` tables are the truth. A record that names a room or a
   * bot outside them is an orphan of a removal that stopped half way (or of a late `onSession`), and goes
   * before anything replays or wakes anyone. Each class is one step that never fails the startup: the
   * recover chain stops at its first throw (`host/index.ts` only logs it), so a failure is logged here
   * and the next class still runs. Skipped while the storage is unusable: a quarantined domain reads
   * nothing, and a damaged `rooms` table would otherwise sweep everything that names a room.
   *
   * Every record is judged against the tables at the moment it is judged, never against a set taken
   * before the first delete: the routes are registered before `recover()` runs (`host/index.ts`), so a
   * command can create a room — and records in it — while an earlier orphan is still being deleted.
   */
  async function sweepOrphans(): Promise<void> {
    if (!storage.usable) {
      log('app.orphanSweepSkipped', { reason: storage.unavailableReason })
      return
    }
    const roomIds: Pick<ReadonlySet<string>, 'has'> = { has: (roomId) => storage.rooms.get(roomId) !== undefined }
    const botIds: Pick<ReadonlySet<string>, 'has'> = { has: (botId) => storage.bots.get(botId) !== undefined }
    const step = async (table: string, run: () => Promise<number>): Promise<void> => {
      try {
        const purged = await run()
        if (purged > 0) log('app.orphansPurged', { table, purged })
      } catch (error) {
        log('app.orphanPurgeFailed', { table, reason: String(error) })
      }
    }
    // Turns first: a reserved orphan still holds the reservation `turns.recover` is about to count (I17).
    await step('turns', () => turns.purgeOrphans(roomIds))
    await step('orphan-bot turns', () => turns.settleOrphanBots(botIds))
    await step('mails', () => handoff.purgeOrphans(roomIds))
    await step('items', () => items.purgeOrphans(roomIds))
    await step('dispatches', () => dispatch.purgeOrphans(roomIds))
    await step('posts', async () => {
      let purged = 0
      for (const roomId of storage.posts.roomIds()) {
        if (!roomIds.has(roomId)) purged += await posts.removeRoom(roomId)
      }
      return purged
    })
    // Design 003 N6: a session entry for a room that is gone, or that the bot is no longer a member of, is an orphan of a
    // removal that stopped before its row update; the bot's other entries stay. Design 011 §4.4 ①: a stale entry's worktree
    // directory goes before the entry does (the row is the truth afterwards, a failed removal is only logged).
    await step('backend sessions', async () => {
      let purged = 0
      for (const record of storage.backends.list()) {
        if (!botIds.has(record.botId)) continue
        const stale = record.sessions.filter((entry) => !roomIds.has(entry.roomId) || storage.rooms.get(entry.roomId)?.memberIds.includes(record.botId) !== true)
        if (stale.length === 0) continue
        for (const entry of stale) if (entry.worktreePath !== undefined) await removeWorktree(backends.worktree, entry.worktreePath, log)
        const gone = new Set(stale.map((entry) => entry.roomId))
        await storage.backends.update(record.botId, (current) => ({ ...current, sessions: current.sessions.filter((entry) => !gone.has(entry.roomId)) }))
        purged += stale.length
      }
      return purged
    })
    // Each module deletes its own table (I16); the backends row is the registry's (`forgetSession`).
    // Design 011 §4.4 ②: an orphan bot row's worktree directories go before the row that names them does.
    for (const botId of [...new Set([...storage.allowlist.keys(), ...storage.backends.keys()])]) {
      if (botIds.has(botId)) continue
      await step('backends', async () => {
        if (backends.forgetBot === undefined) return 0
        for (const entry of storage.backends.get(botId)?.sessions ?? []) {
          if (entry.worktreePath !== undefined) await removeWorktree(backends.worktree, entry.worktreePath, log)
        }
        await backends.forgetBot(botId)
        return 1
      })
      await step('allowlist', async () => {
        await approval.forgetBot(botId)
        return 1
      })
    }
    // Design 011 §4.4 ③ / L14: a worktree prepared for a session whose id never landed (a crash anywhere in the first open —
    // the row entry is written only when the id lands, §10-1) is known to no row. Only directories the repository lists under
    // `.agents/worktrees/`, named after a bot's session branch, that no entry references go; a dispatch's `bot-rooms-disp_…`
    // never. Startup only: a first open in flight is in the same window at any other moment.
    await step('worktrees', async () => {
      const worktree = backends.worktree
      if (worktree?.list === undefined || worktree.repoRootOf === undefined) return 0
      const botIdsKnown = new Set(storage.bots.list().map((bot) => bot.id))
      const listed = new Map<string, readonly string[]>()
      let removed = 0
      for (const room of storage.rooms.list()) {
        for (const botId of room.memberIds) {
          const bot = storage.bots.get(botId)
          const base = room.defaultWorkingDir ?? bot?.workingDirs[0]
          const root = base === undefined ? undefined : await worktree.repoRootOf(base).catch(() => undefined)
          if (root === undefined) continue
          // One `list` per repository: several rooms may sit in the same one (`--show-toplevel` answers a realpath).
          if (!listed.has(root)) listed.set(root, await worktree.list(root).catch(() => []))
          for (const path of listed.get(root) ?? []) {
            if (sessionWorktreeBotIdOf(path, root, botIdsKnown) === undefined) continue
            // Judged at the moment of removal, like every other step: an entry written meanwhile keeps its directory.
            const referenced = storage.backends.list().some((record) => record.sessions.some((entry) => entry.worktreePath === path))
            if (referenced) continue
            await removeWorktree(worktree, path, log)
            removed += 1
            log('session.worktreeOrphanRemoved', { path })
          }
        }
      }
      return removed
    })
  }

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
      await sweepOrphans()
      // Index + I10 + stale approval cards first; the pending count is rebuilt by turns before any
      // handoff-eval reserves a turn (I17); the F34 handoff scan runs after the replay is queued.
      await rooms.recover()
      // F18 immediately settles delivered turns, so retain their startup states for design 016 F1.
      const startupTurns = options.itemsAutoCreate === false ? [] : turns.list()
      await turns.recover()
      await rooms.recoverHandoffs()
      await handoff.recover()
      await dispatch.recover()
      await items.recoverPlaceholders(startupTurns).catch(() => log('item.recoveryFailed', {}))
      if (items.autoCreate) await rooms.recoverItemProgress().catch(() => log('item.recoveryFailed', {}))
      await items.recover()
      items.start()
      log('app.recovered', {})
    },
    async dispose() {
      unsubscribeProgress()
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

