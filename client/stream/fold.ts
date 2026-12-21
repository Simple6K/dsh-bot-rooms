/**
 * Design 004 §4.5 「折叠 / 分割线」 (N5, K7): the fold is pure view state. The room's clear point hides the
 * loaded posts at or below it (`seq <= clearPoint.seq`) until the person unfolds them; nothing is deleted and
 * no count / paging / catch-up is touched. A clear point older than the loaded window folds nothing
 * (F16: the snapshot only carries the tail 200, the older page joins the region once it is paged in).
 */
import type { PostDto } from '../../shared/protocol/dto.ts'

export interface FoldResult {
  /** What the stream renders: every loaded post once unfolded, otherwise only the ones after the clear point. */
  readonly visible: readonly PostDto[]
  /** The loaded posts of the fold region (`seq <= clearPoint.seq`) — what the fold row counts, in `seq` order. */
  readonly folded: readonly PostDto[]
  /**
   * Cards the fold row's 「含 M 张待处理卡片」 counts, in `seq` order: the cards of the region still waiting for a
   * person, plus — while folded — a worker's pending approval that lies after the clear point but whose progress
   * card sits in the region, so it lost its nest and resurfaces as a top-level card (`groupWorkerApprovals`
   * only sees `visible`). Unfolded, that approval hangs on its worker card again and is simply visible.
   */
  readonly pending: readonly PostDto[]
}

const NONE: readonly PostDto[] = Object.freeze([])

/** A card a person still has to answer; the same pair of states `client/shell/botLight.ts` lights `waiting` for. */
export function isWaitingCard(post: PostDto): boolean {
  if (post.card === undefined) return false
  return (post.card.type === 'approval' && post.card.state === 'pending') || (post.card.type === 'question' && post.card.state === 'open')
}

/** Design 004 §4.5 「worker 审批嵌套」: a `pending` worker approval after the clear point whose worker card is in the region. */
function orphanedWorkerApprovals(posts: readonly PostDto[], folded: readonly PostDto[], clearPoint: { readonly seq: number }): readonly PostDto[] {
  const foldedDispatches = new Set<string>()
  for (const post of folded) {
    if (post.card?.type === 'worker' && post.dispatchId !== undefined) foldedDispatches.add(post.dispatchId)
  }
  if (foldedDispatches.size === 0) return NONE
  return posts.filter((post) => post.seq > clearPoint.seq && post.dispatchId !== undefined && foldedDispatches.has(post.dispatchId) && post.card?.type === 'approval' && post.card.state === 'pending')
}

/**
 * Splits the loaded posts of a room at its clear point. `visible` is the input list itself (same reference)
 * when nothing is folded, so a `useMemo` over it does not churn; `folded` / `pending` describe the region
 * regardless of `expanded` (the fold row only shows while folded).
 */
export function foldPosts(posts: readonly PostDto[], clearPoint: { readonly seq: number } | undefined, expanded: boolean): FoldResult {
  if (clearPoint === undefined) return { visible: posts, folded: NONE, pending: NONE }
  const folded = posts.filter((post) => post.seq <= clearPoint.seq)
  if (folded.length === 0) return { visible: posts, folded: NONE, pending: NONE }
  const waiting = folded.filter(isWaitingCard)
  const pending = expanded ? waiting : [...waiting, ...orphanedWorkerApprovals(posts, folded, clearPoint)]
  if (expanded) return { visible: posts, folded, pending: pending.length === 0 ? NONE : pending }
  return { visible: posts.filter((post) => post.seq > clearPoint.seq), folded, pending: pending.length === 0 ? NONE : pending }
}
