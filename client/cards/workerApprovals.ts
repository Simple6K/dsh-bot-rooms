/**
 * Which approval cards hang on a worker's progress card (product rule: a worker's permission request goes
 * into the room as an approval card attached to that dispatch's card — allow lets it through, reject /
 * timeout / cancel denies it). The protocol already carries the link: a post names its dispatch in
 * `dispatchId` (the worker card has it, a turn's approval card never does), so an approval-card post with a
 * `dispatchId` belongs to the worker-card post of the same dispatch and needs no new field.
 *
 * A worker approval whose progress card is not among the loaded posts (it may lie beyond the older-page
 * boundary, or a host that writes the approval without a card) stays a top-level card rather than vanish.
 */
import type { PostDto } from '../../shared/protocol/dto.ts'

export interface WorkerApprovalGroups {
  /** Per dispatch id (only dispatches whose worker card is loaded), in `seq` order. */
  readonly approvalsOf: ReadonlyMap<string, readonly PostDto[]>
  /** Posts rendered inside their worker card, i.e. the ones the stream must not render as their own row. */
  readonly nested: ReadonlySet<string>
}

export function groupWorkerApprovals(posts: readonly PostDto[]): WorkerApprovalGroups {
  const workerDispatches = new Set<string>()
  const approvalsOf = new Map<string, PostDto[]>()
  for (const post of posts) {
    const dispatchId = post.dispatchId
    if (dispatchId === undefined || post.card === undefined) continue
    if (post.card.type === 'worker') workerDispatches.add(dispatchId)
    else if (post.card.type === 'approval') approvalsOf.set(dispatchId, [...(approvalsOf.get(dispatchId) ?? []), post])
  }
  const nested = new Set<string>()
  for (const [dispatchId, list] of approvalsOf) {
    if (!workerDispatches.has(dispatchId)) {
      approvalsOf.delete(dispatchId)
      continue
    }
    for (const post of list) nested.add(post.id)
  }
  return { approvalsOf, nested }
}
