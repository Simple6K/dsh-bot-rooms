/**
 * Shared harness for the L3/L4 tests: the storage double (`tests/storage/helpers`), one scripted
 * `BotBackend` that records every delivery and lets a test decide when a turn finishes, and the
 * real composition root (`host/app`). `restart()` closes the app and builds a new one over the same
 * files to exercise the 5.3 recovery paths.
 */
import { randomUUID } from 'node:crypto'
import { createHarness, cleanupHomes, type Harness as StorageHarness } from '../storage/helpers/harness.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import { BackendOpenError, TurnCancelled, TurnFailed, type BackendSession, type BackendSink, type BotBackend, type BotBackendInput, type GitWorktree, type ProbeReply, type TurnInput, type WorkerInput, type WorkerSession } from '../../host/ports.ts'

export type ReplyScript = (botId: string, input: TurnInput) => string | Promise<string>

export interface Delivery {
  readonly botId: string
  readonly input: TurnInput
  readonly signal: AbortSignal
}

/** A backend whose replies come from `script`; a script that awaits a deferred keeps the turn `delivered`. */
export class ScriptedBackend implements BotBackend {
  script: ReplyScript = () => 'ok'
  readonly deliveries: Delivery[] = []
  readonly opens: string[] = []
  /** Every `open` input in order: what the scheduler decided for cwd (design 003 N1) and the room. */
  readonly openInputs: BotBackendInput[] = []
  readonly cancels: string[] = []
  /** The latest sink per bot (a one-room test reads the bot's sink here); the sessions themselves are per (bot, room). */
  readonly sinks = new Map<string, BackendSink>()
  probe: ProbeReply = { kind: 'unreadable' }
  /** While set, every `open` rejects with it before a session exists (the F3 / F4 paths). */
  openError: Error | undefined
  /** The bots with a delivery that has not returned yet (any room). */
  readonly inflight = new Set<string>()
  /** `bot\u0000room` of every delivery in flight: one turn per (bot, room), like every real adapter (design 003 N2). */
  readonly inflightKeys = new Set<string>()
  /**
   * How long an aborted delivery keeps the bot in flight before it returns (ms). A real adapter does
   * not let go at the instant of the abort (stream-json clears its in-flight turn in a `finally`,
   * cli-acp waits for the session cancel), and the scheduler must not hand the bot a second turn before that.
   */
  abortExitMs = 0
  /** While set, every `open` waits for it before a session exists: a turn that is still opening its session. */
  openGate: Promise<void> | undefined

  async open(input: BotBackendInput, sink: BackendSink): Promise<BackendSession> {
    if (this.openError !== undefined) throw this.openError
    this.opens.push(input.bot.id)
    this.openInputs.push(input)
    if (this.openGate !== undefined) await this.openGate
    this.sinks.set(input.bot.id, sink)
    // Design 003 N2: like the real adapters, a session is the bot's in one room; the in-flight guard is per session.
    const key = `${input.bot.id}\u0000${input.roomId ?? ''}`
    return {
      deliver: async (turn, signal) => {
        if (this.inflightKeys.has(key)) {
          throw new TurnFailed(`another turn of bot ${input.bot.id} is already running in this room`)
        }
        this.inflightKeys.add(key)
        this.inflight.add(input.bot.id)
        const delivery: Delivery = { botId: input.bot.id, input: turn, signal }
        this.deliveries.push(delivery)
        try {
          // Like a real adapter, an abort ends the delivery (F2 timeout / F9 cancel) with the cause.
          const aborted = new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => { reject(new TurnCancelled(String(signal.reason))) }, { once: true })
          })
          const text = await Promise.race([this.script(input.bot.id, turn), aborted])
          if (signal.aborted) throw new TurnCancelled(String(signal.reason))
          return { text }
        } finally {
          if (signal.aborted && this.abortExitMs > 0) await new Promise((resolve) => { setTimeout(resolve, this.abortExitMs) })
          this.inflightKeys.delete(key)
          if (![...this.inflightKeys].some((other) => other.startsWith(`${input.bot.id}\u0000`))) this.inflight.delete(input.bot.id)
        }
      },
      cancel: async (cause) => { this.cancels.push(cause) },
    }
  }

  async openWorker(_input: BotBackendInput, _worker: WorkerInput): Promise<WorkerSession> {
    throw new BackendOpenError('config', false, 'the scripted backend runs no workers')
  }

  /** `bot\u0000room` of every session the host closed for good or for the cap (design 003 `disposeRoom`). */
  readonly disposedRooms: string[] = []
  async disposeRoom(botId: string, roomId: string): Promise<void> {
    this.disposedRooms.push(`${botId}\u0000${roomId}`)
  }

  async probeReply(): Promise<ProbeReply> {
    return this.probe
  }

  /** Design 008: the bot's latest sink raises the signal, the way an adapter does per frame; a sink without `onActivity` drops it (N1). */
  heartbeat(botId: string): void {
    this.sinks.get(botId)?.onActivity?.({ type: 'heartbeat' })
  }

  toolStart(botId: string, callId: string, name: string, detail?: string): void {
    this.sinks.get(botId)?.onActivity?.({ type: 'tool-start', callId, name, ...(detail === undefined ? {} : { detail }) })
  }

  toolEnd(botId: string, callId: string, outcome: 'done' | 'failed'): void {
    this.sinks.get(botId)?.onActivity?.({ type: 'tool-end', callId, outcome })
  }
}

export interface AppHarness {
  readonly storage: StorageHarness
  readonly backend: ScriptedBackend
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  app(): BotRoomsApp
  /** Closes the current app and builds a new one over the same files (simulates a restart). */
  restart(): Promise<void>
  cleanup(): Promise<void>
}

const apps: BotRoomsApp[] = []

export interface AppHarnessOptions {
  readonly log?: Log | undefined
  /** The host clock (`now` of every module); default `Date.now`. A test that reads a settlement time passes a controllable one. */
  readonly now?: (() => number) | undefined
  readonly turnRunMaxMs?: number | undefined
  /** Design 008 K2: the delivery ceiling (`Config.turns.maxWallMs`); also the session-capacity wait bound (K11). */
  readonly turnWallMaxMs?: number | undefined
  readonly maxOpenSessions?: number | undefined
  readonly forgetRoomSession?: ((botId: string, roomId: string) => Promise<void>) | undefined
  /** `BackendRegistry.openWorker`: a workers double (`tests/dispatch/helpers.ts` `FakeWorkers.openWorker`); absent → no worker backend. */
  readonly openWorker?: ((input: BotBackendInput, worker: WorkerInput) => Promise<WorkerSession>) | undefined
  /** The `GitWorktree` behind dispatches (`FakeWorktree`); absent → dispatch.start answers WorktreeFailed. */
  readonly worktree?: GitWorktree | undefined
}

export async function createAppHarness(options: AppHarnessOptions = {}): Promise<AppHarness> {
  const storage = await createHarness()
  const backend = new ScriptedBackend()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }); options.log?.(event, data) }
  let app: BotRoomsApp | undefined
  const build = async (): Promise<void> => {
    const opened = await storage.open()
    // `forgetBot` is wired the way `host/index.ts` wires it (`forgetSession` → the `backends` row goes); the
    // scripted backend owns no process, so there is nothing to dispose.
    app = createApp(opened, {
      backendFor: () => backend, openWorker: options.openWorker, worktree: options.worktree,
      forgetBot: async (botId) => { await opened.backends.delete(botId) },
      ...(options.forgetRoomSession === undefined ? {} : { forgetRoomSession: options.forgetRoomSession }),
    }, {
      log, sleep: async () => {},
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.turnRunMaxMs === undefined ? {} : { turnRunMaxMs: options.turnRunMaxMs }),
      ...(options.turnWallMaxMs === undefined ? {} : { turnWallMaxMs: options.turnWallMaxMs }),
      ...(options.maxOpenSessions === undefined ? {} : { maxOpenSessions: options.maxOpenSessions }),
    })
    apps.push(app)
    await app.recover()
  }
  await build()
  return {
    storage,
    backend,
    logs,
    app: () => {
      if (app === undefined) throw new Error('app disposed')
      return app
    },
    async restart() {
      await app?.dispose()
      app = undefined
      await build()
    },
    async cleanup() {
      await app?.dispose()
      app = undefined
      await storage.cleanup()
      await cleanupHomes()
    },
  }
}

/**
 * A harness whose `backends` row is wired the way `host/index.ts:175-177` wires it (`onSessionClosed` →
 * `forgetRoomSession`): a forgotten (bot, room) session leaves its row entry, so a test can read the row
 * (design 003 N7 / design 004 N3).
 */
export async function createAppHarnessWithStoredSessions(options: Omit<AppHarnessOptions, 'forgetRoomSession'> = {}): Promise<AppHarness> {
  let h: AppHarness
  // Wired the way `host/index.ts` + `host/backends/index.ts` wire it: the registry's `forgetRoomSession` (which
  // propagates a failed write, #7) over the closure with the missing-row guard — so a test that fails the
  // `backends` row write exercises the production path, not a shortcut.
  const registry = createBackends({
    ctx: { on: () => () => undefined, get: () => undefined } as never,
    readSoul: async () => '',
    readMemory: async () => '',
    forgetRoomSession: async (botId, roomId) => {
      const table = h.app().storage.backends
      if (table.get(botId) === undefined) return
      await table.update(botId, (current) => ({ ...current, sessions: current.sessions.filter((entry) => entry.roomId !== roomId) }))
    },
  })
  h = await createAppHarness({ ...options, forgetRoomSession: registry.forgetRoomSession })
  return h
}

export async function disposeAll(): Promise<void> {
  for (const app of apps.splice(0)) {
    try {
      await app.dispose()
    } catch {
      // a test that already disposed it
    }
  }
  await cleanupHomes()
}

/**
 * A script whose deliveries at `hanging` indexes (0-based, in `backend.deliveries` order) wait for the
 * gate — those turns stay `delivered` until `release()`; every other delivery replies at once.
 */
export function gatedScript(h: AppHarness, hanging: readonly number[], text = 'at once'): { readonly release: () => void } {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  h.backend.script = (() => {
    const index = h.backend.deliveries.length - 1
    return hanging.includes(index) ? gate.then(() => 'late') : Promise.resolve(text)
  }) as ReplyScript
  return { release }
}

/** Polls until `predicate` holds (delivery is asynchronous by design); fails loudly after 2 s. */
export async function waitFor<T>(read: () => T | Promise<T>, predicate: (value: T) => boolean, what = 'condition', timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (predicate(value)) return value
    if (Date.now() > deadline) throw new Error(`waitFor timed out: ${what}`)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}

export function commandId(): string {
  return `cmd-${randomUUID()}`
}

export const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
