/**
 * Test doubles for the dispatch tests: a `GitWorktree` that records `prepare` / `remove` (and can
 * fail like F10 / F11), and a `BotBackend.openWorker` double that records every worker input and
 * hands each worker's sink back so a test can play the worker (progress, exit, crash, cancel).
 */
import { BackendOpenError, type BackendSink, type BotBackendInput, type GitWorktree, type WorkerInput, type WorkerSession } from '../../host/ports.ts'

export interface PreparedWorktree {
  readonly repo: string
  readonly branch: string
}

export class FakeWorktree implements GitWorktree {
  readonly prepares: PreparedWorktree[] = []
  readonly removals: string[] = []
  failPrepare: Error | undefined
  baseCommit = '0123abcd'
  /** While set, every `prepare` waits for it after recording the call (a `git worktree add` that takes seconds). */
  hold: Promise<void> | undefined

  async prepare(repo: string, branch: string): Promise<{ readonly path: string; readonly baseCommit: string }> {
    if (this.failPrepare !== undefined) throw this.failPrepare
    this.prepares.push({ repo, branch })
    if (this.hold !== undefined) await this.hold
    return { path: `${repo}/.agents/worktrees/${branch.replaceAll('/', '-')}`, baseCommit: this.baseCommit }
  }

  async remove(path: string): Promise<void> {
    this.removals.push(path)
  }
}

export interface FakeWorker {
  readonly input: BotBackendInput
  readonly worker: WorkerInput
  readonly cancels: string[]
}

export class FakeWorkers {
  readonly opened: FakeWorker[] = []
  openError: Error | undefined
  /** Set per test to return an already-known session type; default records and returns a cancel recorder. */
  failNextWith: BackendOpenError | undefined
  /** While set, an `openWorker` records itself and then waits: a worker process that is still being started. */
  holdOpen: Promise<void> | undefined

  readonly openWorker = async (input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession> => {
    if (this.failNextWith !== undefined) {
      const error = this.failNextWith
      this.failNextWith = undefined
      throw error
    }
    if (this.openError !== undefined) throw this.openError
    const record: FakeWorker = { input, worker, cancels: [] }
    this.opened.push(record)
    if (this.holdOpen !== undefined) await this.holdOpen
    return {
      cancel: async (cause) => { record.cancels.push(cause) },
    }
  }

  /** The sink of the n-th opened worker. */
  sink(index = 0): BackendSink {
    const record = this.opened[index]
    if (record === undefined) throw new Error(`worker ${String(index)} was not opened`)
    return record.worker.sink
  }
}
