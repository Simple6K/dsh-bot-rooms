/**
 * Test doubles for the dispatch tests: a `GitWorktree` that records `prepare` / `remove` (and can
 * fail like F10 / F11), and a `BotBackend.openWorker` double that records every worker input and
 * hands each worker's sink back so a test can play the worker (progress, exit, crash, cancel).
 */
import { mkdirSync } from 'node:fs'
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
  /** While set, the worktree path lives under it and `prepare` creates the directory like `git worktree add` does (design 010's follow-up checks it exists). */
  root: string | undefined
  /** Design 011 N13: relative directories `prepare` creates inside the worktree (a tracked room sub-directory). */
  subdirs: readonly string[] = []
  /** Design 011 N13: `repoRootOf` answers the root for exactly these directories (a Map so a symlinked path can name the same root). */
  readonly repos = new Map<string, string>()
  /** Design 011 §4.4 ③: what `list(root)` answers. */
  readonly listed = new Map<string, readonly string[]>()
  readonly lists: string[] = []
  readonly prunes: string[] = []
  /** While set, `remove` throws it (a directory deleted by hand, L15). */
  failRemove: Error | undefined
  /** Design 011 L16: worktree paths `exists` answers false for (a directory deleted by hand); every other path "exists" (the fake's are not on disk). */
  readonly missing = new Set<string>()

  async prepare(repo: string, branch: string): Promise<{ readonly path: string; readonly baseCommit: string }> {
    if (this.failPrepare !== undefined) throw this.failPrepare
    this.prepares.push({ repo, branch })
    if (this.hold !== undefined) await this.hold
    const path = `${this.root ?? ''}${repo}/.agents/worktrees/${branch.replaceAll('/', '-')}`
    if (this.root !== undefined) {
      mkdirSync(path, { recursive: true })
      for (const dir of this.subdirs) mkdirSync(`${path}/${dir}`, { recursive: true })
    }
    return { path, baseCommit: this.baseCommit }
  }

  async remove(path: string): Promise<void> {
    if (this.failRemove !== undefined) throw this.failRemove
    this.removals.push(path)
  }

  async repoRootOf(dir: string): Promise<string | undefined> {
    return this.repos.get(dir)
  }

  async list(repo: string): Promise<readonly string[]> {
    this.lists.push(repo)
    return this.listed.get(repo) ?? []
  }

  async prune(repo: string): Promise<void> {
    this.prunes.push(repo)
  }

  exists(path: string): boolean {
    return !this.missing.has(path)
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
  /** While set, every `cancel` records itself and then waits for it: a cancel that takes time (the child is being torn down). */
  holdCancel: Promise<void> | undefined
  /** While set, handed to every session as `ended` (design 010 L13): the test decides when the execution really ended. */
  ended: Promise<void> | undefined
  /** Design 010 R3: every session reports its agent session id (`sess-<n>`, the resumed id on a resume) through `WorkerInput.onSession`, like the real backends; off = a backend without ids. */
  reportSessions = true
  /** Design 010 R2: a `resumeSessionId` the backend cannot restore → the round opens fresh on `freshBrief` and reports `mode: 'fresh'`. */
  failResume = false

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
    // The real backends report the mode before the open resolves and the id when they have it (R2 / R3); a resumed round keeps the predecessor's id.
    const resume = worker.resumeSessionId
    const resumed = resume !== undefined && !this.failResume
    if (this.reportSessions) worker.onSession?.({ mode: resumed ? 'resume' : 'fresh', sessionId: resumed ? resume : `sess-${String(this.opened.length)}` })
    return {
      cancel: async (cause) => {
        record.cancels.push(cause)
        if (this.holdCancel !== undefined) await this.holdCancel
      },
      ...(this.ended === undefined ? {} : { ended: this.ended }),
    }
  }

  /** The sink of the n-th opened worker. */
  sink(index = 0): BackendSink {
    const record = this.opened[index]
    if (record === undefined) throw new Error(`worker ${String(index)} was not opened`)
    return record.worker.sink
  }
}
