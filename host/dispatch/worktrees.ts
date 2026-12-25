/**
 * #4 (design 010 D2): a dispatch lineage shares one worktree across its rounds, so the directory is given back only
 * when the lineage closes — its final allowed round settles, its room / bot is deleted, or its records are purged.
 * The caller writes the record / card first (commit point first); a cleanup failure is only logged and never changes
 * the settlement. `GitWorktree.remove` deletes the directory and keeps the branch; a directory already gone falls
 * back to `prune`, like the session worktree (design 011 L15).
 */
import { existsSync } from 'node:fs'
import { roundOf } from '../../shared/domain/index.ts'
import type { GitWorktree } from '../ports.ts'
import type { DispatchRecord } from '../storage/index.ts'
import { repoRootOfPath } from '../worktree-paths.ts'

export type DispatchWorktreeCleanup = 'removed' | 'failed'

export type DispatchLog = (event: string, data: Record<string, unknown>) => void

export async function removeDispatchWorktree(
  worktree: GitWorktree | undefined,
  path: string,
  log: DispatchLog,
  context: Record<string, unknown>,
): Promise<DispatchWorktreeCleanup> {
  if (worktree === undefined) return 'removed'
  try {
    await worktree.remove(path)
    return 'removed'
  } catch (error) {
    if (!existsSync(path)) {
      const root = repoRootOfPath(path)
      if (root !== undefined && worktree.prune !== undefined) {
        await worktree.prune(root).catch((pruneError: unknown) => {
          log('dispatch.worktreePruneFailed', { ...context, path, reason: String(pruneError) })
        })
      }
      return 'removed'
    }
    log('dispatch.worktreeRemoveFailed', { ...context, path, reason: String(error) })
    return 'failed'
  }
}

export interface DispatchWorktreeLifecycle {
  /** Give `path` back once; a failed removal is not marked, so a later close trigger (or startup recovery) retries it. */
  readonly cleanup: (path: string, context: Record<string, unknown>) => Promise<void>
  /**
   * #4 decision A: the lineage keeps its shared worktree while a follow-up is still possible (design 010 D2, N2); once
   * its final allowed round has settled (round >= `maxRounds`), no successor can be opened and the directory goes back.
   */
  readonly closeLineage: (dispatchId: string) => Promise<void>
}

export function createDispatchWorktreeLifecycle(input: {
  readonly worktree: GitWorktree | undefined
  readonly log: DispatchLog
  readonly recordOf: (dispatchId: string) => DispatchRecord | undefined
  readonly maxRounds: number
}): DispatchWorktreeLifecycle {
  // A lineage shares one directory and several close triggers may name it (settlement, cancelRoom, cancelBot, purgeOrphans).
  const cleaned = new Set<string>()
  const cleanup = async (path: string, context: Record<string, unknown>): Promise<void> => {
    if (cleaned.has(path)) return
    if (await removeDispatchWorktree(input.worktree, path, input.log, context) === 'removed') cleaned.add(path)
  }
  const closeLineage = async (dispatchId: string): Promise<void> => {
    const record = input.recordOf(dispatchId)
    // Only a settled record closes its lineage: a settlement that failed leaves the turn `running` with its worktree needed.
    if (record === undefined || record.state === 'running') return
    const round = roundOf((id) => input.recordOf(id), dispatchId)
    if (round === undefined || round < input.maxRounds) return
    await cleanup(record.worktreePath, { dispatchId })
  }
  return { cleanup, closeLineage }
}

/**
 * #4: a worker execution that never reports its end within the retire bound after a cancel is recorded as a residual —
 * the worker session's `cancel` has already run its backend's bounded `waitForExit`. Only ids and the wait are logged;
 * no env entry or token ever enters this record. Fire-and-forget: a stuck teardown must not hold the cancel.
 */
export function watchCancelResidual(input: {
  readonly log: DispatchLog
  readonly waitMs: number
  readonly dispatchId: string
  readonly botId: string
  readonly ended: Promise<void> | undefined
}): void {
  const { ended } = input
  if (ended === undefined) return
  let timer: ReturnType<typeof setTimeout> | undefined
  void Promise.race([
    ended.then(() => true, () => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false) }, input.waitMs); timer.unref?.() }),
  ]).then((settled) => {
    if (timer !== undefined) clearTimeout(timer)
    if (!settled) input.log('dispatch.cancelResidual', { dispatchId: input.dispatchId, botId: input.botId, waitMs: input.waitMs })
  })
}
