/**
 * Enum boundaries between the domain and protocol models (design 2.3: each layer keeps its own
 * literal union; every boundary has an explicit toDto / fromDto with a `never` exhaustiveness check,
 * never structural assignment). The two unions are equal today (tests/protocol asserts the sets);
 * a rename on either side fails the switch below at compile time instead of leaking silently.
 */
import type {
  ApprovalCardState as DApproval, DispatchState as DDispatch, ItemEventKind as DEventKind, ItemStatus as DItem,
  PostKind as DPostKind, ReplyMode as DReplyMode, QuestionCardState as DQuestion, TurnState as DTurn, WorkerCardState as DWorker
} from './types.ts'
import type {
  ApprovalCardState as PApproval, DispatchState as PDispatch, ItemEventKind as PEventKind,
  ItemStatus as PItem, PostKind as PPostKind, ReplyMode as PReplyMode, QuestionCardState as PQuestion, TurnState as PTurn,
  WorkerCardState as PWorker
} from '../protocol/enums.ts'

/** Reachable only when a `switch` over a union missed a case; at runtime it means corrupt data. */
export function exhaustive(value: never): never {
  throw new Error(`unhandled case: ${JSON.stringify(value) ?? String(value)}`)
}

class UnknownEnumValue extends Error {
  constructor(what: string, value: unknown) {
    super(`${what}: unknown value ${JSON.stringify(value) ?? String(value)}`)
    this.name = 'UnknownEnumValue'
  }
}

export const itemStatusToDto = (status: DItem): PItem => {
  switch (status) {
    case 'planned': return 'planned'
    case 'working': return 'working'
    case 'waiting': return 'waiting'
    case 'needs_you': return 'needs_you'
    case 'done': return 'done'
    case 'canceled': return 'canceled'
    default: return exhaustive(status)
  }
}
export const itemStatusFromDto = (value: unknown): DItem => {
  switch (value) {
    case 'planned': case 'working': case 'waiting': case 'needs_you': case 'done': case 'canceled': return value
    default: throw new UnknownEnumValue('item status', value)
  }
}

export const turnStateToDto = (state: DTurn): PTurn => {
  switch (state) {
    case 'reserved': return 'reserved'
    case 'delivered': return 'delivered'
    case 'done': return 'done'
    case 'failed': return 'failed'
    case 'cancelled': return 'cancelled'
    case 'unknown': return 'unknown'
    default: return exhaustive(state)
  }
}
export const turnStateFromDto = (value: unknown): DTurn => {
  switch (value) {
    case 'reserved': case 'delivered': case 'done': case 'failed': case 'cancelled': case 'unknown': return value
    default: throw new UnknownEnumValue('turn state', value)
  }
}

export const replyModeToDto = (mode: DReplyMode): PReplyMode => {
  switch (mode) {
    case 'mentions': return 'mentions'
    case 'bot': return 'bot'
    case 'all': return 'all'
    default: return exhaustive(mode)
  }
}
export const replyModeFromDto = (value: unknown): DReplyMode => {
  switch (value) {
    case 'mentions': case 'bot': case 'all': return value
    default: throw new UnknownEnumValue('reply mode', value)
  }
}

export const approvalCardStateToDto = (state: DApproval): PApproval => {
  switch (state) {
    case 'pending': return 'pending'
    case 'allowed': return 'allowed'
    case 'rejected': return 'rejected'
    case 'cancelled': return 'cancelled'
    case 'unavailable': return 'unavailable'
    default: return exhaustive(state)
  }
}
export const approvalCardStateFromDto = (value: unknown): DApproval => {
  switch (value) {
    case 'pending': case 'allowed': case 'rejected': case 'cancelled': case 'unavailable': return value
    default: throw new UnknownEnumValue('approval card state', value)
  }
}

export const questionCardStateToDto = (state: DQuestion): PQuestion => {
  switch (state) {
    case 'open': return 'open'
    case 'answered': return 'answered'
    case 'expired': return 'expired'
    case 'cancelled': return 'cancelled'
    default: return exhaustive(state)
  }
}
export const questionCardStateFromDto = (value: unknown): DQuestion => {
  switch (value) {
    case 'open': case 'answered': case 'expired': case 'cancelled': return value
    default: throw new UnknownEnumValue('question card state', value)
  }
}

export const workerCardStateToDto = (state: DWorker): PWorker => {
  switch (state) {
    case 'running': return 'running'
    case 'done': return 'done'
    case 'failed': return 'failed'
    case 'terminated': return 'terminated'
    case 'unknown': return 'unknown'
    default: return exhaustive(state)
  }
}
export const workerCardStateFromDto = (value: unknown): DWorker => {
  switch (value) {
    case 'running': case 'done': case 'failed': case 'terminated': case 'unknown': return value
    default: throw new UnknownEnumValue('worker card state', value)
  }
}

export const itemEventKindToDto = (kind: DEventKind): PEventKind => {
  switch (kind) {
    case 'made': return 'made'
    case 'edited': return 'edited'
    case 'status': return 'status'
    case 'commented': return 'commented'
    case 'linked': return 'linked'
    case 'reassigned': return 'reassigned'
    case 'wait_ended': return 'wait_ended'
    default: return exhaustive(kind)
  }
}
export const itemEventKindFromDto = (value: unknown): DEventKind => {
  switch (value) {
    case 'made': case 'edited': case 'status': case 'commented': case 'linked': case 'reassigned': case 'wait_ended': return value
    default: throw new UnknownEnumValue('item event kind', value)
  }
}

export const dispatchStateToDto = (state: DDispatch): PDispatch => {
  switch (state) {
    case 'running': return 'running'
    case 'succeeded': return 'succeeded'
    case 'failed': return 'failed'
    case 'unknown': return 'unknown'
    default: return exhaustive(state)
  }
}
export const dispatchStateFromDto = (value: unknown): DDispatch => {
  switch (value) {
    case 'running': case 'succeeded': case 'failed': case 'unknown': return value
    default: throw new UnknownEnumValue('dispatch state', value)
  }
}

export const postKindToDto = (kind: DPostKind): PPostKind => {
  switch (kind) {
    case 'message': return 'message'
    case 'system': return 'system'
    case 'card': return 'card'
    default: return exhaustive(kind)
  }
}
export const postKindFromDto = (value: unknown): DPostKind => {
  switch (value) {
    case 'message': case 'system': case 'card': return value
    default: throw new UnknownEnumValue('post kind', value)
  }
}
