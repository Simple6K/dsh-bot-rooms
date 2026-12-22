/**
 * What hangs on a worker's progress card. Product rule: a worker's permission request goes into the room as an
 * approval card attached to that dispatch's card — allow lets it through, reject / timeout / cancel denies it.
 * The protocol already carries the link: a post names its dispatch in `dispatchId` (the worker card has it, a
 * turn's approval card never does), so an approval-card post with a `dispatchId` belongs to the worker-card post
 * of the same dispatch and needs no new field. Design 009 DW5 adds the second kind: the worker-failed receipt line
 * (a system post whose `notice` names the dispatch) nests into the card of that dispatch the same way, so a person
 * reads outcome, reason and whether the bot was told on one card.
 *
 * A nested post whose progress card is not among the loaded posts (it may lie beyond the older-page boundary, or a
 * host that writes the approval / receipt without a card) stays a top-level row rather than vanish.
 */
import type { PostDto } from '../../shared/protocol/dto.ts'

export interface WorkerApprovalGroups {
  /** Per dispatch id (only dispatches whose worker card is loaded), in `seq` order. */
  readonly approvalsOf: ReadonlyMap<string, readonly PostDto[]>
  /**
   * Per dispatch id, the worker-failed receipt line nested into that dispatch's worker card. A dispatch settles once,
   * so there is one; should two lines name the same dispatch (WF9), the larger `seq` wins and the other stays a row.
   */
  readonly receiptOf: ReadonlyMap<string, PostDto>
  /** Posts rendered inside their worker card, i.e. the ones the stream must not render as their own row. */
  readonly nested: ReadonlySet<string>
}

export function groupWorkerApprovals(posts: readonly PostDto[]): WorkerApprovalGroups {
  const workerDispatches = new Set<string>()
  const approvalsOf = new Map<string, PostDto[]>()
  const receipts = new Map<string, PostDto[]>()
  for (const post of posts) {
    if (post.card === undefined) {
      const notice = post.notice
      if (notice?.kind === 'worker-failed') receipts.set(notice.dispatchId, [...(receipts.get(notice.dispatchId) ?? []), post])
      continue
    }
    const dispatchId = post.dispatchId
    if (dispatchId === undefined) continue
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
  const receiptOf = new Map<string, PostDto>()
  for (const [dispatchId, list] of receipts) {
    if (!workerDispatches.has(dispatchId)) continue
    const latest = list.reduce((newest, post) => (post.seq > newest.seq ? post : newest))
    receiptOf.set(dispatchId, latest)
    nested.add(latest.id)
  }
  return { approvalsOf, receiptOf, nested }
}
