/**
 * Domain model (design 2.3 "领域模型"): pure data, zero IO, no dsh imports (R1).
 * Each status is this layer's own literal union; `tests/protocol` asserts set equality with the
 * protocol unions (I15). Persistence records map into these on read and back on write.
 */
import type { FollowUpMode } from './dispatch-lineage.ts'

export const ITEM_STATUSES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]
export const ITEM_OPEN_STATUSES = ['planned', 'working', 'waiting', 'needs_you'] as const

export const ITEM_LINK_TYPES = ['dispatch', 'pr', 'url', 'file', 'handoff'] as const satisfies readonly ItemLink['type'][]
export type ItemLinkType = (typeof ITEM_LINK_TYPES)[number]
export const ITEM_TITLE_SOURCES = ['first-line', 'model'] as const
export type ItemTitleSource = (typeof ITEM_TITLE_SOURCES)[number]

export const TURN_STATES = ['reserved', 'delivered', 'done', 'failed', 'cancelled', 'unknown'] as const
export type TurnState = (typeof TURN_STATES)[number]

export const REPLY_MODES = ['mentions', 'bot', 'all'] as const
export type ReplyMode = (typeof REPLY_MODES)[number]

export const APPROVAL_CARD_STATES = ['pending', 'allowed', 'rejected', 'cancelled', 'unavailable'] as const
export const QUESTION_CARD_STATES = ['open', 'answered', 'expired', 'cancelled'] as const
export const WORKER_CARD_STATES = ['running', 'done', 'failed', 'terminated', 'unknown'] as const

export type ApprovalCardState = (typeof APPROVAL_CARD_STATES)[number]
export type QuestionCardState = (typeof QUESTION_CARD_STATES)[number]
export type WorkerCardState = (typeof WORKER_CARD_STATES)[number]

/** The protocol's `AGENT_PERMISSION_MODES`, written here again on purpose (I15: one literal union per layer). */
export const AGENT_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions'] as const
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number]

/**
 * One permission setting: the mode and / or the allow rules a Claude Code–family CLI is started with. Absent
 * fields are not sent; an empty setting is "not set" (`normalizePermissionSettings`).
 */
export interface AgentPermissionSettings {
  readonly mode?: AgentPermissionMode | undefined
  readonly allow?: readonly string[] | undefined
}

/** A room's setting for one member bot: inherit, send nothing, or send these (`shared/protocol/permission.ts`). */
export type MemberPermission =
  | { readonly inherit: true }
  | { readonly inherit: false }
  | { readonly inherit: false; readonly settings: AgentPermissionSettings }

export interface Bot {
  readonly id: string
  readonly name: string
  readonly avatarColor: string
  readonly homeDir: string
  /** Authoritative working directories (decision 12). */
  readonly workingDirs: readonly string[]
  readonly agent: AgentRef
  readonly paused: boolean
  /** The bot-level permission setting (absent = not set). */
  readonly permission?: AgentPermissionSettings | undefined
}

export type ExternalAgentRef = { readonly kind: 'cli-acp' | 'claude-code' | 'ccb-dev' | 'codex' | 'antigravity'; readonly command: string; readonly args: readonly string[] }
export type AgentRef = { readonly kind: 'dsh-agent' } | ExternalAgentRef

export interface Room {
  readonly id: string
  readonly name: string
  readonly memberIds: readonly string[]
  readonly replyMode: ReplyMode
  readonly designatedBotId: string | undefined
  readonly defaultWorkingDir: string | undefined
  /** Per member bot id, only the members with an explicit (non-inherit) setting; absent when none. */
  readonly memberPermissions?: Readonly<Record<string, MemberPermission>> | undefined
  /**
   * Design 004 K1: the room's history clear point. `seq` = the room's `lastSeq` when the clear was committed
   * (0 for an empty room), `at` = the commit time in ms. Nothing is deleted: the client folds `seq <= clearPoint.seq`
   * and the catch-up only reads what comes after it. Only the latest one is kept; absent = never cleared.
   */
  readonly clearPoint?: { readonly seq: number; readonly at: number } | undefined
}

/** Roster slice the mention functions need; `members` are the room's member bots. */
export interface RoomRoster {
  readonly memberIds: readonly string[]
  readonly replyMode: ReplyMode
  readonly designatedBotId: string | undefined
}

export interface Named {
  readonly id: string
  readonly name: string
}

export interface MemberInfo extends Named {
  readonly paused: boolean
}

export type Author = { readonly kind: 'human' } | { readonly kind: 'system' } | { readonly kind: 'bot'; readonly botId: string; readonly name: string }

export type Card =
  | { readonly type: 'approval'; readonly state: ApprovalCardState; readonly callId?: string | undefined; readonly toolName: string; readonly reason?: string | undefined; readonly decision?: 'allow' | 'reject' | undefined }
  | { readonly type: 'question'; readonly state: QuestionCardState; readonly title: string; readonly callId?: string | undefined; readonly questions: readonly Question[]; readonly answer?: readonly string[] | undefined }
  | { readonly type: 'worker'; readonly state: WorkerCardState; readonly task: string; readonly branch?: string | undefined; readonly steps?: readonly Step[] | undefined }

export interface Question {
  readonly prompt: string
  readonly options: readonly string[]
  readonly multi?: boolean | undefined
  readonly recommended?: number | undefined
  /** Per-option descriptions in `options` order (a ccb-dev AskUserQuestion carries them); absent when none. */
  readonly descriptions?: readonly string[] | undefined
  /** Short chip label above the prompt (AskUserQuestion `header`). */
  readonly header?: string | undefined
}

export interface Step {
  readonly at: number
  readonly text: string
  readonly state?: 'running' | 'done' | 'failed' | undefined
}

/** A turn attached to a room message: the ones a human post triggered, or a bot post's own. */
export interface RoomTurn {
  readonly operationId: string
  readonly botId: string
  readonly botName: string
  /** A failed turn: it never marks the bot as "seen to here" (Orca `!turn.error`). */
  readonly error: boolean
}

/** Room message as the catch-up and turn-body functions see it (posts plus their turns). */
export interface RoomMessage {
  readonly id: string
  readonly roomId: string
  readonly seq: number
  readonly author: Author
  readonly text: string
  readonly createdAt: number
  readonly turns: readonly RoomTurn[]
  /** File names of attached images; the body lists them, the catch-up carries them as data. */
  readonly images?: readonly string[] | undefined
  /** Hand-off line only: who asked whom; such a line never starts a new chain. */
  readonly mentioned?: boolean | undefined
  readonly requester?: { readonly id: string; readonly name: string } | undefined
  /** The bot reply a human post quotes (`ReplyRef`); absent on every other message. */
  readonly replyTo?: ReplyRef | undefined
}

/**
 * A human post that quotes a bot's reply. A snapshot taken when the post lands: posts never change
 * (I14), so the name and the one-line excerpt stay readable without loading the quoted post.
 */
export interface ReplyRef {
  readonly postId: string
  /** Absent when the human quotes their own earlier message (2026-12-18): quoted as data, wakes nobody. */
  readonly botId?: string | undefined
  /** The quoted bot's name; '' for the human's own message (the client says 「你」). */
  readonly name: string
  readonly excerpt: string
}

export type PostKind = 'message' | 'system' | 'card'

/**
 * Design 009 §3: what became of telling the direct dispatcher (the hand-off's asker, the dispatch's bot) about a
 * failure. `botName` is '' when the hand-off mail is gone. The client renders the result line from `state` alone
 * (C-9's spirit: never from the prose).
 */
export interface Receipt {
  readonly botName: string
  /** The hand-off target's name at settlement time; absent on a worker receipt. */
  readonly targetName?: string | undefined
  readonly state: 'notified' | 'absent' | 'declined' | 'failed' | 'targetGone'
  /** Why `failed`: the error's code / message, one line. */
  readonly detail?: string | undefined
}

/**
 * A system post that names the one command its human reader can click (F31 「重试交接」, F26 / F32
 * 「重发」). The kind — never the prose — selects the button, so the client does not parse `text`.
 * Design 009 K6 / DW5: `turn-failed` offers 「重试」 for every non-post turn's failure post and carries the
 * receipt; `turn-cancelled` and `worker-failed` carry a receipt and no command.
 */
export type SystemNotice =
  | { readonly kind: 'handoff-incomplete'; readonly turnOpId: string }
  | { readonly kind: 'mail-failed'; readonly itemId: string; readonly eventId: string }
  | { readonly kind: 'turn-failed'; readonly turnOpId: string; readonly receipt?: Receipt | undefined }
  | { readonly kind: 'turn-cancelled'; readonly turnOpId: string; readonly receipt: Receipt }
  | { readonly kind: 'worker-failed'; readonly dispatchId: string; readonly receipt: Receipt }

/** A room-stream entry. After it is written only `card` may change, and only via `posts.mutateCard` (I14). */
export interface Post {
  readonly id: string
  readonly roomId: string
  readonly seq: number
  readonly author: Author
  readonly kind: PostKind
  readonly text: string
  readonly createdAt: number
  readonly commandId: string | undefined
  readonly card: Card | undefined
  readonly itemId: string | undefined
  readonly dispatchId: string | undefined
  readonly turnOpId: string | undefined
  /** Only on system posts that offer a retry (F31 / F26); absent everywhere else. */
  readonly notice?: SystemNotice | undefined
  /** Only on human message posts that quote a bot's reply; absent everywhere else. */
  readonly replyTo?: ReplyRef | undefined
}

/** Design 009 §3: how a hand-off target's turn ended, as its receipt states it. */
export type ReceiptOutcome = 'failed' | 'cancelled'

export type TurnTrigger =
  | { readonly kind: 'post'; readonly roomId: string; readonly postId: string }
  | { readonly kind: 'handoff'; readonly roomId: string; readonly mailId: string; readonly fromPostId: string }
  | { readonly kind: 'handoff_result'; readonly roomId: string; readonly mailId: string }
  | { readonly kind: 'wake'; readonly roomId: string; readonly eventId: string }
  /**
   * Design 009 K2: the hand-off target's turn failed / was cancelled and the asker gets this receipt turn. The
   * facts are frozen here because a retry puts the target's record back to `reserved` and clears its `error`;
   * `attempts` + `settledAt` make the id (one receipt per failed settlement, N1).
   */
  | {
    readonly kind: 'handoff_failed'
    readonly roomId: string
    readonly mailId: string
    readonly targetName: string
    readonly outcome: ReceiptOutcome
    /** Already cut to `handoffReceiptReasonMax` code units. */
    readonly error: string
    readonly attempts: number
    /** The `updatedAt` the winning `settle` wrote on the target's record; only the id reads it. */
    readonly settledAt: number
  }
  /**
   * Design 009 DW2: a worker settled without success and its bot gets this receipt turn. The dispatch record is
   * immutable once settled, so the body reads it back at delivery; `cardPostId` anchors the clear-point guard.
   */
  | { readonly kind: 'worker_failed'; readonly roomId: string; readonly dispatchId: string; readonly cardPostId?: string | undefined; readonly outcome: 'failed' | 'cancelled' | 'unknown' }

export interface Turn {
  readonly operationId: string
  readonly roomId: string
  readonly botId: string
  readonly trigger: TurnTrigger
  readonly state: TurnState
  readonly attempts: number
  /** Frozen catch-up snapshot keyed by `contextVersion`; empty for `handoff_result` (I4). */
  readonly context: string | undefined
  readonly contextVersion: number
  readonly runningMs: number
  readonly handoffEvaluated: boolean
  readonly handedTo: readonly string[]
  readonly depth: number
}

export type CatchUpLine = {
  readonly author: Author
  readonly text: string
  readonly images?: readonly string[] | undefined
  /** The quote a human line carries, so 「第二段展开讲讲」 keeps its referent in the history. */
  readonly replyTo?: ReplyRef | undefined
}

export type Audience =
  | {
    readonly kind: 'ok'
    readonly botIds: readonly string[]
    readonly addressed: boolean
    readonly pausedRemoved: readonly string[]
    /**
     * Set only when a quote woke a bot that no `@` already named (the composer hint reads it):
     * `only` = nobody was @-mentioned, `added` = the quote woke one more than the `@`s did.
     */
    readonly quoted?: 'only' | 'added' | undefined
  }
  /**
   * `unavailable`: a leading `@` matched nothing; `ambiguous`: a `@` matched several members;
   * `notMember`: reply mode `bot` names a bot that is no longer in the room (I10 data inconsistency).
   */
  | { readonly kind: 'invalid'; readonly reason: 'unavailable' | 'ambiguous' | 'notMember'; readonly at: number }

export interface Mention {
  readonly start: number
  readonly end: number
  readonly leading: boolean
  readonly match: 'member' | 'ambiguous' | 'none'
  readonly ids: readonly string[]
}

export interface ReplyMention {
  readonly id: string
  readonly start: number
}

export interface HandoffInput {
  readonly reply: string
  readonly speakerBotId: string
  readonly members: readonly MemberInfo[]
  readonly handedTo: readonly string[]
  readonly depth: number
}

export interface HandoffTarget {
  readonly botId: string
  readonly start: number
}

export interface CatchUpInput {
  readonly messages: readonly RoomMessage[]
  /** operationId → completed reply text for this bot. */
  readonly completed: ReadonlyMap<string, string>
  readonly botId: string
}

export interface TurnBodyInput {
  readonly roomName: string
  readonly botName: string
  readonly original: RoomMessage
  readonly catchUp: string
  /** Present for handoff turns: names the requester and asks for a turn (Orca handoff prefix); `handoffId` is the mail the reply tool answers. */
  readonly handoff?: { readonly requesterName: string; readonly handoffId?: string | undefined } | undefined
  /** Present for wake turns: the item summary replaces the post instruction. `itemId` names the item in the instruction (a CLI bot cannot look it up). */
  readonly wake?: { readonly itemTitle: string; readonly itemStatus: ItemStatus; readonly note: string; readonly itemId?: string | undefined } | undefined
  /** Present for `handoff_result` turns: the target declined; the catch-up is empty for these (3.4). */
  readonly handoffRejected?: { readonly fromName: string; readonly reason: string | undefined } | undefined
  /**
   * Present for `handoff_failed` turns (design 009 §4.1 ⑤). `sinceThen` = the human retried the target since
   * this settlement (`done` / `running` / failed again), in which case `lastSteps` is empty: the activity ring
   * belongs to the retry. `depthCapped` = an @ in the reply wakes nobody. `depthLimit` = the cap the prose names
   * (the plugin config `handoffs.depthMax`); absent → `LIMITS.handoffDepthMax`.
   */
  readonly handoffFailed?: {
    readonly targetName: string
    readonly outcome: ReceiptOutcome
    readonly error: string
    readonly lastSteps: readonly string[]
    readonly sinceThen?: 'done' | 'running' | 'failed' | undefined
    readonly depthCapped: boolean
    readonly depthLimit?: number | undefined
  } | undefined
  /** Present for `worker_failed` turns (design 009 §4.2 ③): the bot's own worker settled without success; every fact is read back from the settled dispatch. */
  readonly workerFailed?: {
    readonly dispatchId: string
    readonly task: string
    readonly outcome: 'failed' | 'cancelled' | 'unknown'
    readonly reason: string
    readonly branch?: string | undefined
    readonly worktreePath?: string | undefined
    readonly itemId?: string | undefined
    readonly lastSteps: readonly string[]
  } | undefined
  /** Present when the human post quotes a bot's reply: that reply is repeated as quoted data after the instruction. */
  readonly quoted?: { readonly postId: string; readonly authorName: string; readonly text: string } | undefined
  /**
   * Present for a fork turn (design 011 分歧七): the instruction opens with the fork preamble. The transcript a fork
   * inherits may hold the trunk's in-progress request (verified on ccb-dev 2.7.1), so the body must say not to answer it.
   */
  readonly fork?: boolean | undefined
  /**
   * The full names of the other members of the room, as `@Name` addresses them: listed in the room rules so the
   * bot never guesses a name (seen in use: a name in 「」 quotes, or a shortened one, wakes nobody). Absent → not listed.
   */
  readonly members?: readonly string[] | undefined
}

export type ItemEventKind = 'made' | 'edited' | 'status' | 'commented' | 'linked' | 'reassigned' | 'wait_ended'

export interface ItemMail {
  readonly state: 'owed' | 'sent' | 'failed'
  readonly attempts: number
  readonly nextAt: number | undefined
}

export interface ItemEvent {
  readonly id: string
  readonly kind: ItemEventKind
  readonly actor: ItemActor
  readonly data: Readonly<Record<string, unknown>>
  readonly at: number
  /** `null` for events that never wake the owner. */
  readonly mail: ItemMail | null
}

export interface ItemQuestion {
  readonly prompt: string
  readonly options: readonly string[]
  readonly multi: boolean | undefined
  readonly recommended: number | undefined
}

export type DispatchState = 'running' | 'succeeded' | 'failed' | 'unknown'

export interface Dispatch {
  readonly id: string
  readonly roomId: string
  readonly botId: string
  readonly itemId: string | undefined
  readonly repo: string
  readonly task: string
  readonly branch: string
  readonly worktreePath: string
  readonly baseCommit: string
  readonly state: DispatchState
  readonly worker: { readonly pid: number | undefined; readonly sessionId: string | undefined }
  readonly progressPostId: string | undefined
  readonly startedAt: number
  readonly settledAt: number | undefined
  readonly reason: string | undefined
  /** Design 010 D1 / D7: the previous round's dispatch id (a linear lineage); undefined = round 1. Every other field is this round's own. */
  readonly followUpOf: string | undefined
}

/**
 * Design 010 §4.2 (D3): what a follow-up round's worker learns about its previous round on demand (`previousRound`,
 * worker scope only). `report` is the previous `worker_done` body — the subject is not persisted (§10 open question 1);
 * `lastSteps` are the last worker-card steps, `commits` the `baseCommit..HEAD` log lines (the whole lineage's).
 */
export type PreviousRound = {
  readonly round: number
  readonly task: string
  readonly state: DispatchState
  readonly report: string | undefined
  readonly lastSteps: readonly string[]
  readonly commits: readonly string[]
  readonly branch: string
  readonly baseCommit: string
}

/**
 * Design 010 R2 (分歧十三): what `followUp` answers — the new round and the mode that actually ran. The effective mode is
 * a fact of this one call (a `resume` that could not be restored opened `fresh`), so it travels with the answer and is never
 * stored on the record (N7).
 */
export type FollowUpOpened = { readonly dispatch: Dispatch; readonly mode: FollowUpMode }

export type ItemActor = { readonly kind: 'bot'; readonly botId: string } | { readonly kind: 'human' } | { readonly kind: 'system' }

export type ItemLink =
  | { readonly type: 'handoff'; readonly ref: string; readonly toBotId: string }
  | { readonly type: 'dispatch'; readonly ref: string; readonly state: 'working' | 'completed' | 'failed' | 'stopped' | 'unknown' | 'missing' }
  | { readonly type: 'pr'; readonly ref: string }
  | { readonly type: 'url'; readonly ref: string }
  | { readonly type: 'file'; readonly ref: string }

export interface BotItem {
  readonly sourcePostId?: string | undefined
  readonly titleSource: ItemTitleSource
  readonly id: string
  readonly roomId: string
  readonly ownerId: string
  readonly title: string
  readonly status: ItemStatus
  readonly links: readonly ItemLink[]
  readonly ask: { readonly state: 'opening' | 'open' | 'failed' } | undefined
  readonly version: number
  /** Who closed it (absent while open); a bot may not reopen what its human canceled (Orca requireOwnerWrite). */
  readonly closedBy?: ItemActor | undefined
}

export type ItemTransitionErrorCode = 'ItemClosed' | 'NotOwner' | 'InvalidTransition'

export type ItemTransitionResult = { readonly ok: true } | { readonly ok: false; readonly code: ItemTransitionErrorCode }

/** Open work blocking a close (design I6, Orca botItemOpenWork; PR refresh is out of v1 scope). */
export interface OpenWork {
  readonly workers: readonly { readonly dispatchId: string; readonly state: 'working' | 'unknown' }[]
}

export type CloseGuardResult = { readonly ok: true } | { readonly ok: false; readonly code: 'ItemHasOpenWork'; readonly blockers: readonly string[] }

export type AskValidation = { readonly ok: true } | { readonly ok: false; readonly code: 'InvalidAsk'; readonly message: string }

/** Outcome of a failed wake enqueue: stay owed with the next backoff, or give up (F26 / F32). */
export type MailAttempt = ItemMail | { readonly state: 'failed'; readonly attempts: number; readonly nextAt: undefined }

export interface WorkerDoneInput {
  readonly dispatchId: string
  readonly outcome?: string | undefined
  readonly subject: string
  readonly body: string
}

export type WorkerDoneValidation = { readonly ok: true; readonly outcome: 'succeeded' | 'failed' } | { readonly ok: false; readonly code: 'InvalidOutcome' }

export type CardTransitionResult = { readonly ok: true } | { readonly ok: false; readonly code: 'InvalidCardTransition' }
