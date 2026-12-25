/**
 * Shared by the design 010 S2 follow-up tests (`worker-follow-up.test.ts`): the real composition root over the fake workers
 * with the knobs S2 needs — a `ShellRunner` double for `previousRound`, a short retire wait, a rounds limit, a worktree
 * directory that exists on disk (the follow-up path checks it), and a second app over the same storage (a restart, or one
 * built without a worker backend).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import type { ShellRequest, ShellResult, ShellRunner } from '../../host/tools/shell.ts'
import { ScriptedBackend } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

export type LogEntry = { readonly event: string; readonly data: Record<string, unknown> }

export interface Options {
  readonly workerRunMaxMs?: number | undefined
  readonly workerRetireWaitMs?: number | undefined
  readonly workerFollowUpRoundsMax?: number | undefined
  /** Build the registry without `openWorker` (`BackendUnavailable` for `start` and `followUp` alike). */
  readonly workers?: boolean
  /** Build without the `shell` dep (`previousRound` answers no commits). */
  readonly shell?: boolean
}

export interface Built {
  readonly app: BotRoomsApp
  readonly backend: ScriptedBackend
  readonly logs: LogEntry[]
  readonly workers: FakeWorkers
  readonly worktree: FakeWorktree
  readonly shell: ShellDouble
  /** A fresh app over the same storage (a restart — the caller disposes the previous one and calls `recover`). */
  build(options?: Options): Promise<BotRoomsApp>
}

/** A `ShellRunner` double: records every request and answers from `reply` (default: a successful command with no output). */
export class ShellDouble {
  readonly requests: ShellRequest[] = []
  reply: ((request: ShellRequest) => ShellResult) | undefined
  readonly run: ShellRunner = async (request) => {
    this.requests.push(request)
    return this.reply === undefined
      ? { exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false }
      : this.reply(request)
  }
}

export async function setup(t: TestContext, options: Options = {}): Promise<Built> {
  const storage = await createHarness()
  const root = mkdtempSync(path.join(tmpdir(), 'bot-rooms-follow-up-'))
  const worktree = new FakeWorktree()
  worktree.root = root
  const workers = new FakeWorkers()
  const logs: LogEntry[] = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const backend = new ScriptedBackend()
  const shell = new ShellDouble()
  const open = async (overrides: Options): Promise<BotRoomsApp> => createApp(await storage.open(), {
    backendFor: () => backend,
    openWorker: overrides.workers === false ? undefined : workers.openWorker,
    worktree,
  }, {
    log, sleep: async () => {},
    ...(overrides.shell === false ? {} : { shell: shell.run }),
    ...(overrides.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: overrides.workerRunMaxMs }),
    ...(overrides.workerRetireWaitMs === undefined ? {} : { workerRetireWaitMs: overrides.workerRetireWaitMs }),
    ...(overrides.workerFollowUpRoundsMax === undefined ? {} : { workerFollowUpRoundsMax: overrides.workerFollowUpRoundsMax }),
  })
  const app = await open(options)
  await app.recover()
  const built: BotRoomsApp[] = [app]
  t.after(async () => {
    // A restart case disposes the first app itself; a second dispose is harmless and must not mask a failure.
    for (const one of built) await one.dispose().catch(() => undefined)
    await storage.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    app, backend, logs, workers, worktree, shell,
    build: async (overrides = {}) => {
      const next = await open(overrides)
      await next.recover()
      built.push(next)
      return next
    },
  }
}

export const logsOf = (built: Pick<Built, 'logs'>, event: string): Array<Record<string, unknown>> => built.logs.filter((entry) => entry.event === event).map((entry) => entry.data)
