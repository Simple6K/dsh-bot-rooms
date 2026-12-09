/**
 * Protocol-model status enumerations (design 2.3). Each of the four model layers keeps its own
 * literal union; `tests/protocol` asserts the sets are equal (I15). Every array is frozen and
 * paired with its union so exhaustive checks (`exhaustive`) stay compile-time safe.
 */
export const REPLY_MODES = ['mentions', 'bot', 'all'] as const
export type ReplyMode = (typeof REPLY_MODES)[number]

export const AUTHOR_KINDS = ['human', 'bot', 'system'] as const
export type AuthorKind = (typeof AUTHOR_KINDS)[number]

export const POST_KINDS = ['message', 'system', 'card'] as const
export type PostKind = (typeof POST_KINDS)[number]

export const CARD_TYPES = ['approval', 'question', 'worker'] as const
export type CardType = (typeof CARD_TYPES)[number]

export const APPROVAL_CARD_STATES = ['pending', 'allowed', 'rejected', 'cancelled', 'unavailable'] as const
export type ApprovalCardState = (typeof APPROVAL_CARD_STATES)[number]

export const QUESTION_CARD_STATES = ['open', 'answered', 'expired', 'cancelled'] as const
export type QuestionCardState = (typeof QUESTION_CARD_STATES)[number]

export const WORKER_CARD_STATES = ['running', 'done', 'failed', 'terminated', 'unknown'] as const
export type WorkerCardState = (typeof WORKER_CARD_STATES)[number]

/** Card state as the flat union the wire carries (design 2.4: `card.state`). */
export const CARD_STATES = [
  ...APPROVAL_CARD_STATES, ...QUESTION_CARD_STATES, ...WORKER_CARD_STATES,
] as const
export type CardState = (typeof CARD_STATES)[number]

export const TURN_STATES = ['reserved', 'delivered', 'done', 'failed', 'cancelled', 'unknown'] as const
export type TurnState = (typeof TURN_STATES)[number]
/** Terminal turn states: no further transition leaves them. */
export const TURN_TERMINAL_STATES = ['done', 'failed', 'cancelled'] as const

export const TRIGGER_KINDS = ['post', 'handoff', 'handoff_result', 'wake'] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

export const ITEM_STATUSES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]
export const ITEM_OPEN_STATUSES = ['planned', 'working', 'waiting', 'needs_you'] as const
export const ITEM_CLOSED_STATUSES = ['done', 'canceled'] as const

export const ITEM_EVENT_KINDS = [
  'made', 'edited', 'status', 'commented', 'linked', 'reassigned', 'wait_ended',
] as const
export type ItemEventKind = (typeof ITEM_EVENT_KINDS)[number]

export const ASK_STATES = ['opening', 'open', 'failed'] as const
export type AskState = (typeof ASK_STATES)[number]

export const DISPATCH_STATES = ['running', 'succeeded', 'failed', 'unknown'] as const
export type DispatchState = (typeof DISPATCH_STATES)[number]

export const MAIL_STATES = ['owed', 'sent', 'failed'] as const
export type MailState = (typeof MAIL_STATES)[number]

export const PEER_MAIL_TYPES = ['handoff', 'handoff_result'] as const
export type PeerMailType = (typeof PEER_MAIL_TYPES)[number]

export const BACKEND_KINDS = ['dsh-agent', 'cli-acp'] as const
export type BackendKind = (typeof BACKEND_KINDS)[number]

/** dsh's closed four-value outcome (dsh/docs/subsystems/approval.md:21). */
export const APPROVAL_OUTCOMES = ['allowed-once', 'rejected', 'cancelled', 'unavailable'] as const
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number]

/** What a human picks on an approval card. */
export const APPROVAL_DECISIONS = ['allow', 'reject'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

export const ACTOR_KINDS = ['bot', 'human', 'system'] as const
export type ActorKind = (typeof ACTOR_KINDS)[number]

export const BOT_LIGHTS = ['idle', 'thinking', 'workerRunning', 'waiting', 'error'] as const
export type BotLight = (typeof BOT_LIGHTS)[number]

/** Persistent and derived resources a change event can name (design 4.2 `kind=`). */
export const RESOURCE_KINDS = ['post', 'item', 'turn', 'bot', 'room', 'dispatch'] as const
export type ResourceKind = (typeof RESOURCE_KINDS)[number]
