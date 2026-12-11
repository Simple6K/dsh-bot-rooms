/**
 * Shared harness for the L3/L4 tests: the storage double (`tests/storage/helpers`), one scripted
 * `BotBackend` that records every delivery and lets a test decide when a turn finishes, and the
 * real composition root (`host/app`). `restart()` closes the app and builds a new one over the same
 * files to exercise the 5.3 recovery paths.
 */
import { randomUUID } from 'node:crypto'
import { createHarness, cleanupHomes, type Harness as StorageHarness } from '../storage/helpers/harness.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { BackendOpenError, TurnCancelled, type BackendSession, type BackendSink, type BotBackend, type BotBackendInput, type ProbeReply, type TurnInput, type WorkerInput, type WorkerSession } from '../../host/ports.ts'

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
  readonly cancels: string[] = []
  readonly sinks = new Map<string, BackendSink>()
  probe: ProbeReply = { kind: 'unreadable' }
  /** While set, every `open` rejects with it before a session exists (the F3 / F4 paths). */
  openError: Error | undefined

  async open(input: BotBackendInput, sink: BackendSink): Promise<BackendSession> {
    if (this.openError !== undefined) throw this.openError
    this.opens.push(input.bot.id)
    this.sinks.set(input.bot.id, sink)
    return {
      deliver: async (turn, signal) => {
        const delivery: Delivery = { botId: input.bot.id, input: turn, signal }
        this.deliveries.push(delivery)
        // Like a real adapter, an abort ends the delivery at once (F2 timeout / F9 cancel) with the cause.
        const aborted = new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => { reject(new TurnCancelled(String(signal.reason))) }, { once: true })
        })
        const text = await Promise.race([this.script(input.bot.id, turn), aborted])
        if (signal.aborted) throw new TurnCancelled(String(signal.reason))
        return { text }
      },
      cancel: async (cause) => { this.cancels.push(cause) },
    }
  }

  async openWorker(_input: BotBackendInput, _worker: WorkerInput): Promise<WorkerSession> {
    throw new BackendOpenError('config', false, 'the scripted backend runs no workers')
  }

  async probeReply(): Promise<ProbeReply> {
    return this.probe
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

export async function createAppHarness(options: { readonly log?: Log | undefined; readonly turnRunMaxMs?: number | undefined } = {}): Promise<AppHarness> {
  const storage = await createHarness()
  const backend = new ScriptedBackend()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }); options.log?.(event, data) }
  let app: BotRoomsApp | undefined
  const build = async (): Promise<void> => {
    const opened = await storage.open()
    app = createApp(opened, { backendFor: () => backend, openWorker: undefined, worktree: undefined }, { log, sleep: async () => {}, ...(options.turnRunMaxMs === undefined ? {} : { turnRunMaxMs: options.turnRunMaxMs }) })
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
