/**
 * Client store controller: owns the state tree, the `/events` loop with bounded reconnect backoff
 * (F19), the resync → `/state` refresh (F20 / F30) and the dirty → `/resource` refetch. No React
 * here; `react.ts` binds it to `useSyncExternalStore`.
 */
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { ReplyRefDto, TurnDto } from '../../shared/protocol/dto.ts'
import type { ErrorCode } from '../../shared/protocol/errors.ts'
import type { CommandDto, CommandResponse } from '../../shared/protocol/commands.ts'
import { SseEventDtoSchema } from '../../shared/protocol/events.ts'
import type { ResourceQuery } from '../../shared/protocol/routes.ts'
import type { Transport } from '../transport/index.ts'
import { TransportError } from '../transport/http.ts'
import type { SseMessage } from '../transport/sse.ts'
import {
  applyEvent, applyResource, applySnapshot, beginSnapshot, clearQuote, collapseClear, dropBot, dropRoom, expandClear, expandClearPost, initialClientState, selectRoom,
  setConnection, setQuote,
} from './reducer.ts'
import type { ClientState } from './state.ts'
import { parseDirtyKey, type DirtyRef } from './state.ts'

/** A command without its `commandId` (per union member); the store mints one per attempt (F22). */
export type CommandInput = CommandDto extends infer C ? (C extends CommandDto ? Omit<C, 'commandId'> : never) : never

/** Reconnect backoff (F19): 1 s doubling to 30 s. */
export function reconnectDelayMs(attempt: number, limits: Pick<typeof LIMITS, 'sseReconnectMinMs' | 'sseReconnectMaxMs'> = LIMITS): number {
  const n = Math.max(1, Math.floor(attempt))
  return Math.min(limits.sseReconnectMaxMs, limits.sseReconnectMinMs * 2 ** Math.min(n - 1, 30))
}

/** `CommandDto.commandId` needs ≥ 8 chars (commands.ts); the padded form never falls below 16. */
export function mintCommandId(now: number = Date.now(), random: () => number = Math.random): string {
  const rand = (): string => Math.floor(random() * 2 ** 36).toString(36).padStart(7, '0')
  return `${now.toString(36).padStart(8, '0')}-${rand()}${rand()}`
}

export type Sleeper = (ms: number, signal: AbortSignal) => Promise<void>

export interface StoreDeps {
  readonly transport: Transport
  readonly sleep?: Sleeper | undefined
  /** Schedules the dirty flush; injectable so tests run it synchronously. */
  readonly schedule?: ((callback: () => void) => void) | undefined
  readonly newCommandId?: (() => string) | undefined
  readonly logger?: Pick<Console, 'error' | 'warn'> | undefined
}

const defaultSleep: Sleeper = (ms, signal) => new Promise<void>((resolve) => {
  if (signal.aborted) {
    resolve()
    return
  }
  const onAbort = (): void => {
    clearTimeout(timer)
    resolve()
  }
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort)
    resolve()
  }, ms)
  signal.addEventListener('abort', onAbort, { once: true })
})

const defaultSchedule = (callback: () => void): void => {
  setTimeout(callback, 0)
}

export function describe(error: unknown): string {
  if (error instanceof TransportError) return error.message
  if (error instanceof Error) return error.message
  return String(error)
}

export class ClientStore {
  private state: ClientState = initialClientState
  private readonly listeners = new Set<() => void>()
  private readonly transport: Transport
  private readonly sleep: Sleeper
  private readonly schedule: (callback: () => void) => void
  private readonly newCommandId: () => string
  private readonly logger: Pick<Console, 'error' | 'warn'>
  private loop: AbortController | undefined
  private flushScheduled = false
  private flushing = false
  private readonly flushFailures = new Map<string, number>()
  private refreshFailures = 0
  /** Consecutive snapshots that were older than the resync asking for them (C6 makes this ≥ 1 by construction). */
  private refreshRounds = 0
  private refreshQueued = false
  private retryTimer: AbortController | undefined

  constructor(deps: StoreDeps) {
    this.transport = deps.transport
    this.sleep = deps.sleep ?? defaultSleep
    this.schedule = deps.schedule ?? defaultSchedule
    this.newCommandId = deps.newCommandId ?? (() => mintCommandId())
    this.logger = deps.logger ?? console
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): ClientState => this.state

  /** Opens the event stream; the first `resync` triggers the initial snapshot. */
  start(): void {
    if (this.loop !== undefined) return
    this.loop = new AbortController()
    void this.run(this.loop.signal)
  }

  stop(): void {
    this.retryTimer?.abort()
    this.retryTimer = undefined
    this.loop?.abort()
    this.loop = undefined
    this.update((state) => setConnection(state, { connection: 'idle', reconnectAttempt: 0 }))
  }

  /** After 50 failed attempts (F19) the user starts the loop again from here. */
  retryConnection(): void {
    if (this.state.connection !== 'failed') return
    this.stop()
    this.start()
  }

  async selectRoom(roomId: string): Promise<void> {
    this.update((state) => selectRoom(state, roomId))
    await this.refresh()
  }

  /** Pages older posts into the current room (`/resource?kind=post&beforeSeq=`); design 4.2 "首屏只取尾部 200". */
  async loadOlder(roomId: string, beforeSeq: number, limit = 200): Promise<void> {
    const page = await this.transport.http.resource({ kind: 'post', roomId, beforeSeq, limit })
    this.update((state) => applyResource(state, page))
  }

  /** The composer of `roomId` quotes `quote` (「引用」); quoting another reply replaces it, one quote per draft. */
  setQuote(roomId: string, quote: ReplyRefDto): void {
    this.update((state) => setQuote(state, roomId, quote))
  }

  clearQuote(roomId: string): void {
    this.update((state) => clearQuote(state, roomId))
  }

  /** SOUL.md / MEMORY.md of one bot for the editor page (`/resource?kind=bot`). */
  async readBotFiles(botId: string): Promise<{ readonly soul: string; readonly memory: string }> {
    const page = await this.transport.http.resource({ kind: 'bot', id: botId })
    return page.kind === 'bot' ? { soul: page.soul ?? '', memory: page.memory ?? '' } : { soul: '', memory: '' }
  }

  /** One turn with its frozen catch-up, for the 「补课」 chip under a bot reply (`/resource?kind=turn`). */
  async readTurn(operationId: string): Promise<TurnDto | undefined> {
    const page = await this.transport.http.resource({ kind: 'turn', id: operationId })
    return page.kind === 'turn' ? page.turn : undefined
  }

  /** Posts one command with a fresh `commandId`; a failed command is not retried (F22). */
  async send(input: CommandInput): Promise<CommandResponse> {
    const command = { ...input, commandId: this.newCommandId() } as unknown as CommandDto
    return this.transport.http.command(command)
  }

  /**
   * Design 002 `room.remove`. A `RoomNotFound` answer means it is already gone (deleted elsewhere, or
   * an event this client missed): the cache is dropped the same way and nothing is reported.
   */
  async removeRoom(roomId: string): Promise<void> {
    await this.remove({ type: 'room.remove', roomId }, 'RoomNotFound', (state) => dropRoom(state, roomId))
  }

  /** Design 002 `bot.remove`; `BotNotFound` is "already deleted", `BotInRoom` (the bot sits in a room) is refused and thrown. */
  async removeBot(botId: string): Promise<void> {
    await this.remove({ type: 'bot.remove', botId }, 'BotNotFound', (state) => dropBot(state, botId))
  }

  /**
   * Design 004 K2 `room.clearHistory` (the confirm layer's red button). Nothing is patched locally: the room
   * stays, and its `RoomDto` with the new clear point arrives through the `kind='room'` refetch the rooms-row
   * write dirtied (C5 → C6). A `RoomNotFound` answer means the room was deleted elsewhere (F1): dropped like
   * `removeRoom`, nothing reported; any other refusal (503, F9 / F10) is thrown for the confirm layer to toast.
   */
  async clearHistory(roomId: string): Promise<void> {
    await this.remove({ type: 'room.clearHistory', roomId }, 'RoomNotFound', (state) => dropRoom(state, roomId))
  }

  /** Design 004 K7 「点击展开」: unfolds the fold of `roomId`'s cached clear point (a no-op without one). */
  expandClear(roomId: string): void {
    this.update((state) => expandClear(state, roomId))
  }

  /**
   * Design 004 §4.5 「跳转配合」: a quote jump / ItemsTab 「在消息流作答」 to `postId` unfolds the fold first
   * when the target sits in it; the caller's `scrollToPost` (50 × 20 ms) waits for the re-render.
   */
  expandClearPost(roomId: string, postId: string): void {
    this.update((state) => expandClearPost(state, roomId, postId))
  }

  /** 「收起」: an unfolded history folds again (the entry reference changes, so the stream re-renders). */
  collapseClear(roomId: string): void {
    this.update((state) => collapseClear(state, roomId))
  }

  /** The shared path of `removeRoom` / `removeBot` / `clearHistory`: send once, swallow the "already gone" code by dropping the cache. */
  private async remove(input: CommandInput, goneCode: ErrorCode, drop: (state: ClientState) => ClientState): Promise<void> {
    try {
      await this.send(input)
    } catch (error) {
      if (!(error instanceof TransportError) || error.code !== goneCode) throw error
      this.update(drop)
    }
  }

  /**
   * Fetches `/state` for the current room (C6: `atSeq` sampled host-side before any table read);
   * wire events buffer until it lands. A snapshot older than the resync that asked for it is
   * followed by one more fetch. Retries are bounded (≤ 5 with backoff), then the loop reports `failed`.
   */
  async refresh(): Promise<void> {
    const state = this.state
    if (state.snapshotInFlight) {
      this.refreshQueued = true
      return
    }
    // Without a room the global snapshot (bots + room summaries) still lands so the left rail can list them.
    const roomId = state.currentRoomId
    this.update(beginSnapshot)
    try {
      const snapshot = await this.transport.http.state(roomId)
      if (roomId !== undefined && this.state.currentRoomId !== roomId) this.update((s) => ({ ...s, snapshotInFlight: false, pending: [] }))
      else this.update((s) => applySnapshot(s, snapshot, roomId))
      this.refreshFailures = 0
      if (this.refreshQueued) {
        this.refreshQueued = false
        this.refreshRounds = 0
        void this.refresh()
      } else if (this.state.needsResync) {
        this.refreshRounds += 1
        if (this.refreshRounds < LIMITS.retryAbsoluteMax) {
          void this.refresh()
        } else {
          this.update((state) => setConnection(state, { error: 'snapshot keeps lagging behind the event stream; waiting for the next change' }))
        }
      } else {
        this.refreshRounds = 0
        this.scheduleFlush()
      }
    } catch (error) {
      this.update((s) => setConnection({ ...s, snapshotInFlight: false, pending: [] }, { error: describe(error) }))
      this.retryRefresh(error)
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    let attempt = 0
    while (!signal.aborted) {
      const { epoch, lastSeq } = this.state
      this.update((state) => setConnection(state, { connection: attempt === 0 ? 'connecting' : 'reconnecting', reconnectAttempt: attempt }))
      try {
        await this.transport.events({
          cursor: epoch !== undefined && lastSeq !== undefined ? { epoch, seq: lastSeq } : undefined,
          signal,
          onOpen: () => {
            attempt = 0
            this.update((state) => setConnection(state, { connection: 'open', reconnectAttempt: 0, error: undefined }))
          },
          onEvent: (message) => this.onWireEvent(message),
        })
        if (signal.aborted) return
      } catch (error) {
        if (signal.aborted) return
        this.update((state) => setConnection(state, { error: describe(error) }))
      }
      attempt += 1
      if (attempt > LIMITS.sseReconnectMax) {
        this.update((state) => setConnection(state, { connection: 'failed', reconnectAttempt: attempt }))
        return
      }
      await this.sleep(reconnectDelayMs(attempt), signal)
    }
  }

  private onWireEvent(message: SseMessage): void {
    if (message.event !== 'change' && message.event !== 'resync' && message.event !== 'ping') return
    let json: unknown
    try {
      json = JSON.parse(message.data)
    } catch {
      this.logger.warn(`bot-rooms.store: ignoring non-JSON event: ${message.data.slice(0, 120)}`)
      return
    }
    const parsed = SseEventDtoSchema.safeParse(json)
    if (!parsed.success) {
      this.logger.warn(`bot-rooms.store: ignoring malformed event: ${parsed.error.message}`)
      return
    }
    const before = this.state
    this.update((state) => applyEvent(state, parsed.data))
    const after = this.state
    if (after === before) return
    if (after.needsResync) void this.refresh()
    else if (after.dirty.size > 0) this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || this.state.dirty.size === 0) return
    this.flushScheduled = true
    this.schedule(() => {
      this.flushScheduled = false
      void this.flush()
    })
  }

  /** Refetches every dirty resource; a key failing 5 times is dropped and surfaced as an error. */
  private async flush(): Promise<void> {
    if (this.flushing) return
    this.flushing = true
    try {
      let deferred = false
      for (const key of [...this.state.dirty]) {
        const ref = parseDirtyKey(key)
        if (ref === undefined) {
          this.dropDirty(key)
          continue
        }
        try {
          const page = await this.transport.http.resource(resourceQueryOf(ref))
          // A `removed` event that landed while this page was in flight cleared the key (design 002): the page was sampled before the deletion and would put the deleted room or bot back into the list.
          if (!this.state.dirty.has(key)) {
            this.flushFailures.delete(key)
            continue
          }
          this.flushFailures.delete(key)
          this.update((state) => applyResource(state, page))
        } catch (error) {
          const failures = (this.flushFailures.get(key) ?? 0) + 1
          this.flushFailures.set(key, failures)
          this.logger.error(`bot-rooms.store: refetch ${key} failed (${String(failures)}): ${describe(error)}`)
          if (failures >= LIMITS.retryAbsoluteMax) {
            this.dropDirty(key)
            this.update((state) => setConnection(state, { error: `resource ${key} unavailable: ${describe(error)}` }))
          } else {
            deferred = true
          }
        }
      }
      if (deferred) {
        const wait = Math.min(...[...this.state.dirty].map((key) => reconnectDelayMs(this.flushFailures.get(key) ?? 1)))
        void this.sleep(wait, this.retryTimer?.signal ?? new AbortController().signal).then(() => this.scheduleFlush())
      } else if (this.state.dirty.size > 0) {
        this.scheduleFlush()
      }
    } finally {
      this.flushing = false
    }
  }

  private dropDirty(key: string): void {
    this.update((state) => {
      if (!state.dirty.has(key)) return state
      const dirty = new Set(state.dirty)
      dirty.delete(key)
      return { ...state, dirty }
    })
  }

  private retryRefresh(error: unknown): void {
    if (this.refreshQueued) {
      this.refreshQueued = false
      void this.refresh()
      return
    }
    this.refreshFailures += 1
    if (this.refreshFailures >= LIMITS.retryAbsoluteMax) {
      this.update((state) => setConnection(state, { connection: 'failed', error: describe(error) }))
      return
    }
    this.retryTimer?.abort()
    const timer = new AbortController()
    this.retryTimer = timer
    void this.sleep(reconnectDelayMs(this.refreshFailures), timer.signal).then(() => {
      if (!timer.signal.aborted) void this.refresh()
    })
  }

  private update(reduce: (state: ClientState) => ClientState): void {
    const next = reduce(this.state)
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }
}

function resourceQueryOf(ref: DirtyRef): ResourceQuery {
  return ref.kind === 'post' ? { kind: 'post', roomId: ref.id } : { kind: ref.kind, id: ref.id }
}