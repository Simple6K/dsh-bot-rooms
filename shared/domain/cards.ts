/**
 * Card state machine (design 4.5). Terminal states are irreversible; only the listed fields of a
 * card type may change (I14). Worker steps may only grow, and only the latest step may be rewritten.
 */
import type { ApprovalCardState, Card, CardTransitionResult, QuestionCardState, Step, WorkerCardState } from './types.ts'

const APPROVAL_NEXT: Partial<Record<ApprovalCardState, readonly ApprovalCardState[]>> = { pending: ['allowed', 'rejected', 'cancelled', 'unavailable'] }
const QUESTION_NEXT: Partial<Record<QuestionCardState, readonly QuestionCardState[]>> = { open: ['answered', 'expired', 'cancelled'] }
const WORKER_NEXT: Partial<Record<WorkerCardState, readonly WorkerCardState[]>> = { running: ['done', 'failed', 'terminated', 'unknown'] }
const MUTABLE: { [K in Card['type']]: readonly string[] } = {
  approval: ['decision'],
  question: ['answer'],
  worker: ['steps']
}

const allows = <S extends Card['state']>(table: Partial<Record<S, readonly S[]>>, from: S, to: S): boolean =>
  (table[from] as readonly S[] | undefined)?.includes(to) ?? false

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

/**
 * Worker steps: append, and rewrite the latest one in place (its text / state); nothing earlier
 * may change or vanish, and a rewritten step keeps its `at` — a new timestamp is a new step.
 */
function stepsExtend(previous: readonly Step[] | undefined, next: readonly Step[]): boolean {
  const kept = previous ?? []
  if (next.length < kept.length) {
    return false
  }
  for (let index = 0; index < kept.length; index += 1) {
    const before = kept[index]
    const after = next[index]
    if (before === undefined || after === undefined || same(before, after)) {
      continue
    }
    if (index !== kept.length - 1 || before.at !== after.at) {
      return false
    }
  }
  return true
}

/** A state with no row in its table is terminal: nothing leaves it and its fields are frozen. */
const isTerminal = (card: Card): boolean =>
  card.type === 'approval'
    ? APPROVAL_NEXT[card.state] === undefined
    : card.type === 'question'
      ? QUESTION_NEXT[card.state] === undefined
      : WORKER_NEXT[card.state] === undefined

export function cardTransition(current: Card, patch: Partial<Card>): CardTransitionResult {
  if (patch.type !== undefined && patch.type !== current.type) {
    return { ok: false, code: 'InvalidCardTransition' }
  }
  const state = patch.state
  if (state !== undefined) {
    const legal =
      current.type === 'approval'
        ? allows(APPROVAL_NEXT, current.state, state as ApprovalCardState)
        : current.type === 'question'
          ? allows(QUESTION_NEXT, current.state, state as QuestionCardState)
          : allows(WORKER_NEXT, current.state, state as WorkerCardState)
    if (!legal) {
      return { ok: false, code: 'InvalidCardTransition' }
    }
  } else if (isTerminal(current) && Object.keys(patch).some((key) => key !== 'type')) {
    return { ok: false, code: 'InvalidCardTransition' }
  }
  const allowed = new Set<string>(['type', 'state', ...MUTABLE[current.type]])
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) {
      return { ok: false, code: 'InvalidCardTransition' }
    }
  }
  if (current.type === 'worker' && 'steps' in patch && patch.steps !== undefined && !stepsExtend(current.steps, patch.steps)) {
    return { ok: false, code: 'InvalidCardTransition' }
  }
  return { ok: true }
}
